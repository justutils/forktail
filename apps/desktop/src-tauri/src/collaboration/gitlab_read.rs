use super::{PullEntry, PullPage, Repository, first_line, number, status, string, web};
use serde_json::Value;
use url::Url;

const PAGE_SIZE: u32 = 30;
const COMMIT_SEARCH_PAGE_SIZE: u32 = 100;
const MAX_COMMIT_SEARCH_PAGES: u32 = 100;
const DIFF_LIMIT_WARNING: &str =
    "Alcuni file o diff superano i limiti di visualizzazione di GitLab.";

pub(super) fn collection(
    repo: &Repository,
    url: &Url,
    page: u32,
    per_page: u32,
) -> Result<(Vec<Value>, bool), String> {
    let headers = tempfile::NamedTempFile::new().map_err(|error| error.to_string())?;
    let body = repo.request_url_with_headers(
        "GET",
        url,
        false,
        "application/json",
        None,
        Some(headers.path()),
    )?;
    let headers = std::fs::read(headers.path()).map_err(|error| error.to_string())?;
    let rows: Vec<Value> =
        serde_json::from_str(&body).map_err(|_| "Elenco di GitLab non valido.")?;
    let more = has_more(
        &String::from_utf8_lossy(&headers),
        page,
        per_page,
        rows.len(),
    );
    Ok((rows, more))
}

fn has_more(headers: &str, page: u32, per_page: u32, rows: usize) -> bool {
    let mut next_page = None;
    let mut total_pages = None;
    let mut links = None;
    // curl can include a proxy's CONNECT response before GitLab's headers.
    for (name, value) in headers
        .lines()
        .rev()
        .take_while(|line| !line.starts_with("HTTP/"))
        .filter_map(|line| line.split_once(':'))
    {
        let value = value.trim();
        if name.eq_ignore_ascii_case("x-next-page") {
            next_page = if value.is_empty() {
                Some(false)
            } else {
                value.parse::<u32>().ok().map(|next| next > page)
            };
        } else if name.eq_ignore_ascii_case("x-total-pages") {
            total_pages = value.parse::<u32>().ok().map(|total| total > page);
        } else if name.eq_ignore_ascii_case("link") {
            let has_next = value.split(',').any(|link| {
                link.split(';')
                    .skip(1)
                    .any(|param| matches!(param.trim(), "rel=\"next\"" | "rel=next"))
            });
            links = Some(links.unwrap_or(false) || has_next);
        }
    }
    next_page
        .or(links)
        .or(total_pages)
        .unwrap_or(rows == per_page as usize)
}

fn mr_collection(
    repo: &Repository,
    id: &str,
    endpoint: &str,
    page: u32,
    per_page: u32,
) -> Result<(Vec<Value>, bool), String> {
    let url = repo.api(
        &["merge_requests", id, endpoint],
        &[
            ("page", &page.to_string()),
            ("per_page", &per_page.to_string()),
        ],
    );
    collection(repo, &url, page, per_page)
}

pub(super) fn pull_details(
    repo: &Repository,
    id: &str,
    section: &str,
    page: u32,
    commit: Option<&str>,
) -> Result<PullPage, String> {
    let (rows, more) = if let Some(sha) = commit {
        commit_diffs(repo, id, sha, page)?
    } else {
        let endpoint = match section {
            "commits" => "commits",
            "files" => "diffs",
            "checks" => "pipelines",
            _ => return Err("Sezione della merge request non valida.".into()),
        };
        mr_collection(repo, id, endpoint, page, PAGE_SIZE)?
    };

    let warning = if section == "files" {
        if rows.iter().any(diff_omitted) {
            Some(DIFF_LIMIT_WARNING.into())
        } else if !more && commit.is_none() {
            // GitLab can cap the file list separately from the paginated results.
            repo.json(&["merge_requests", id], &[]).ok().and_then(|mr| {
                let returned = u64::from(page - 1) * u64::from(PAGE_SIZE) + rows.len() as u64;
                let count = string(&mr, "/changes_count");
                if exceeds_file_count(&count, returned) {
                    Some(DIFF_LIMIT_WARNING.into())
                } else if returned == 0 && string(&mr, "/detailed_merge_status") == "preparing" {
                    Some("GitLab sta ancora preparando il diff della merge request.".into())
                } else {
                    None
                }
            })
        } else {
            None
        }
    } else {
        None
    };
    Ok(PullPage {
        rows: rows
            .iter()
            .map(|row| match section {
                "files" => diff_entry(row),
                "checks" => pipeline_entry(row),
                _ => commit_entry(row),
            })
            .collect::<Result<_, _>>()?,
        more,
        next: None,
        warning,
    })
}

fn commit_diffs(
    repo: &Repository,
    id: &str,
    sha: &str,
    page: u32,
) -> Result<(Vec<Value>, bool), String> {
    let sha = merge_request_commit(sha, |page| {
        mr_collection(repo, id, "commits", page, COMMIT_SEARCH_PAGE_SIZE)
    })?;
    let page_number = page.to_string();
    let per_page = PAGE_SIZE.to_string();
    let query = [
        ("page", page_number.as_str()),
        ("per_page", per_page.as_str()),
    ];
    let resource = ["repository", "commits", sha.as_str(), "diff"];
    let target = repo.api(&resource, &query);
    collection(repo, &target, page, PAGE_SIZE).or_else(|target_error| {
        let mr = repo.json(&["merge_requests", id], &[])?;
        let source = mr["source_project_id"].as_u64().filter(|id| *id != 0);
        let target = mr["target_project_id"].as_u64();
        let Some(source) = source.filter(|source| Some(*source) != target) else {
            return Err(target_error);
        };
        let mut url = Url::parse(&format!("https://gitlab.com/api/v4/projects/{source}"))
            .expect("valid GitLab project URL");
        url.path_segments_mut()
            .expect("hierarchical URL")
            .extend(resource);
        url.query_pairs_mut().extend_pairs(query);
        collection(repo, &url, page, PAGE_SIZE)
    })
}

fn merge_request_commit(
    sha: &str,
    mut load: impl FnMut(u32) -> Result<(Vec<Value>, bool), String>,
) -> Result<String, String> {
    for commit_page in 1..=MAX_COMMIT_SEARCH_PAGES {
        let (commits, more) = load(commit_page)?;
        if let Some(id) = commits
            .iter()
            .filter_map(|commit| commit["id"].as_str())
            .find(|id| id.eq_ignore_ascii_case(sha))
        {
            return Ok(id.into());
        }
        if !more {
            return Err("Il commit non è presente in questa merge request.".into());
        }
    }
    Err("Limite di ricerca dei commit raggiunto. Apri la merge request su GitLab.".into())
}

fn exceeds_file_count(count: &str, returned: u64) -> bool {
    if let Some(minimum) = count.strip_suffix('+') {
        return minimum
            .parse::<u64>()
            .is_ok_and(|minimum| returned <= minimum);
    }
    count.parse::<u64>().is_ok_and(|count| count > returned)
}

fn commit_entry(row: &Value) -> Result<PullEntry, String> {
    let id = string(row, "/id");
    crate::history::check_sha(&id)
        .map_err(|_| "Identificatore del commit di GitLab non valido.")?;
    Ok(PullEntry {
        id,
        name: first_line(status(row, &["/title", "/message"])),
        author: string(row, "/author_name"),
        ..Default::default()
    })
}

fn pipeline_entry(row: &Value) -> Result<PullEntry, String> {
    let id = number(row, "/id");
    if id.is_empty() || id == "0" {
        return Err("Identificatore della pipeline di GitLab non valido.".into());
    }
    let display = row["iid"].as_u64().filter(|iid| *iid != 0);
    let display = display.map_or_else(|| id.clone(), |iid| iid.to_string());
    Ok(PullEntry {
        name: format!("Pipeline #{display}"),
        status: string(row, "/status"),
        web_url: web(row, "/web_url"),
        id,
        ..Default::default()
    })
}

fn diff_omitted(row: &Value) -> bool {
    row["collapsed"] == true || row["too_large"] == true
}

fn diff_entry(row: &Value) -> Result<PullEntry, String> {
    let old = string(row, "/old_path");
    let new = string(row, "/new_path");
    let deleted = row["deleted_file"] == true;
    let renamed = row["renamed_file"] == true;
    let status = if deleted {
        "removed"
    } else if row["new_file"] == true {
        "added"
    } else if renamed {
        "renamed"
    } else {
        "modified"
    };
    let name = if new.is_empty() || deleted && !old.is_empty() {
        old.clone()
    } else {
        new
    };
    if name.is_empty() {
        return Err("Percorso del file di GitLab non valido.".into());
    }
    let patch = (!diff_omitted(row))
        .then(|| string(row, "/diff"))
        .filter(|patch| !patch.is_empty());
    let counts = patch.as_deref().and_then(hunk_counts);
    Ok(PullEntry {
        name,
        previous_path: if renamed { old } else { String::new() },
        status: status.into(),
        additions: counts.map(|(additions, _)| additions),
        deletions: counts.map(|(_, deletions)| deletions),
        patch,
        ..Default::default()
    })
}

fn hunk_counts(patch: &str) -> Option<(u64, u64)> {
    let mut lines = patch.lines().skip_while(|line| !line.starts_with("@@ "));
    lines.next()?;
    Some(lines.fold(
        (0, 0),
        |(added, removed), line| match line.as_bytes().first() {
            Some(b'+') => (added + 1, removed),
            Some(b'-') => (added, removed + 1),
            _ => (added, removed),
        },
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn pagination_uses_gitlab_headers_and_ignores_proxy_headers() {
        let terminal = "HTTP/1.1 200 Connection established\r\nX-Next-Page: 3\r\n\r\nHTTP/2 200\r\nx-next-page: \r\n\r\n";
        assert!(!has_more(terminal, 2, 30, 30));
        assert!(has_more("HTTP/2 200\r\nX-Next-Page: 3\r\n\r\n", 2, 30, 8));
        assert!(has_more(
            "HTTP/2 200\r\nLink: <https://gitlab.com/api/route?page=3>; rel=\"next\"\r\n\r\n",
            2,
            30,
            30
        ));
        assert!(!has_more(
            "HTTP/2 200\r\nX-Total-Pages: 2\r\n\r\n",
            2,
            30,
            30
        ));
        assert!(has_more("HTTP/2 200\r\n\r\n", 2, 30, 30));
        assert!(!has_more("HTTP/2 200\r\n\r\n", 2, 30, 27));
    }

    #[test]
    fn gitlab_rename_preserves_paths_and_counts_only_hunks() {
        let diff = "--- a/vecchio nome\n+++ b/nuovo nome\n@@ -1 +1 @@\n---testo\n+++testo\n";
        let row = diff_entry(&json!({
            "old_path": "vecchio nome",
            "new_path": "nuovo nome",
            "renamed_file": true,
            "diff": diff,
        }))
        .unwrap();
        assert_eq!(row.name, "nuovo nome");
        assert_eq!(row.previous_path, "vecchio nome");
        assert_eq!(row.status, "renamed");
        assert_eq!(row.patch.as_deref(), Some(diff));
        assert_eq!((row.additions, row.deletions), (Some(1), Some(1)));
    }

    #[test]
    fn oversized_and_binary_diffs_have_no_line_totals() {
        let row = diff_entry(&json!({
            "old_path": "file.png",
            "new_path": "",
            "deleted_file": true,
            "too_large": true,
            "diff": "",
        }))
        .unwrap();
        assert_eq!(row.name, "file.png");
        assert_eq!(row.status, "removed");
        assert_eq!(row.patch, None);
        assert_eq!((row.additions, row.deletions), (None, None));
        assert_eq!(hunk_counts("Binary files a/a and b/a differ"), None);
        assert!(exceeds_file_count("1000+", 1000));
        assert!(!exceeds_file_count("1000+", 1001));
        assert!(exceeds_file_count("42", 41));
        assert!(!exceeds_file_count("42", 42));
        assert!(!exceeds_file_count("", 42));
    }

    #[test]
    fn entries_preserve_commit_sha_and_separate_pipeline_id_from_iid() {
        let sha = "0123456789abcdef0123456789abcdef01234567";
        let commit = commit_entry(&json!({
            "id": sha,
            "short_id": "01234567",
            "title": "Aggiorna la configurazione",
            "author_name": "Ada",
        }))
        .unwrap();
        assert_eq!(commit.id, sha);
        assert_eq!(commit.name, "Aggiorna la configurazione");
        assert_eq!(commit.author, "Ada");
        assert!(commit_entry(&json!({"id": "01234567"})).is_err());
        let url = "https://gitlab.com/group/name/-/pipelines/789";
        let pipeline =
            pipeline_entry(&json!({"id": 789, "iid": 12, "status": "running", "web_url": url}))
                .unwrap();
        assert_eq!(pipeline.id, "789");
        assert_eq!(pipeline.name, "Pipeline #12");
        assert_eq!(pipeline.status, "running");
        assert_eq!(pipeline.web_url.as_deref(), Some(url));
    }

    #[test]
    fn commit_scope_requires_a_full_match_on_a_merge_request_commit_page() {
        let sha = "0123456789abcdef0123456789abcdef01234567";
        let load = |page| match page {
            1 => Ok((
                vec![json!({"id": "0123456789abcdef0123456789abcdef01234568"})],
                true,
            )),
            2 => Ok((vec![json!({"id": sha})], false)),
            _ => panic!("read past the end of the merge request commits"),
        };
        assert_eq!(
            merge_request_commit(&sha.to_ascii_uppercase(), load).unwrap(),
            sha
        );
        assert!(merge_request_commit("0123456789abcdef0123456789abcdef01234569", load).is_err());
    }
}
