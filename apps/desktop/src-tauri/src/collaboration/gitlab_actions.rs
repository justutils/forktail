use super::{
    MergeCheck, MergePreview, Provider, PullComment, PullDiscussion, PullReview, Repository,
    ReviewOutcome, gitlab_read, provider_error_message, review_head_matches, status, string,
};
use serde::Serialize;
use serde_json::{Value, json};
use url::Url;

const GRAPHQL: &str = "https://gitlab.com/api/graphql";
const MERGE_REQUESTS: &str = "merge_requests";

pub(super) fn discussion(repo: &Repository, id: &str, page: u32) -> Result<PullDiscussion, String> {
    let url = repo.api(
        &[MERGE_REQUESTS, id, "notes"],
        &[
            ("per_page", "30"),
            ("page", &page.to_string()),
            ("sort", "asc"),
            ("order_by", "created_at"),
            ("activity_filter", "only_comments"),
        ],
    );
    let (rows, more) = gitlab_read::collection(repo, &url, page, 30)?;
    let comments = rows
        .iter()
        .filter(|row| row["system"] != true)
        .map(|row| PullComment {
            author: status(row, &["/author/name", "/author/username"]),
            body: string(row, "/body"),
            date: string(row, "/created_at"),
            state: String::new(),
        })
        .collect();
    Ok(PullDiscussion {
        comments,
        more,
        next: None,
    })
}

#[derive(Debug, PartialEq, Serialize)]
pub(super) struct PullPermissions {
    can_comment: bool,
    can_approve: bool,
    can_request_changes: bool,
    can_merge: bool,
}

pub(super) fn overview_details(repo: &Repository, id: &str) -> Result<Value, String> {
    let data = graphql_query(
        repo,
        "query($project: ID!, $iid: String!) { project(fullPath: $project) { mergeRequest(iid: $iid) { diffHeadSha commitCount diffStatsSummary { additions deletions } userPermissions { createNote canApprove canMerge } } } }",
        &merge_request_variables(repo, id),
    )?;
    data.pointer("/project/mergeRequest")
        .filter(|mr| mr.is_object())
        .cloned()
        .ok_or_else(|| "Dettagli della merge request non disponibili su GitLab.".into())
}

pub(super) fn permissions(flags: &Value) -> Option<PullPermissions> {
    let can_comment = flags["createNote"].as_bool()?;
    let can_approve = flags["canApprove"].as_bool()?;
    Some(PullPermissions {
        can_comment,
        can_approve,
        can_request_changes: can_approve && can_comment,
        can_merge: flags["canMerge"].as_bool()?,
    })
}

fn permission_flags(repo: &Repository, id: &str) -> Result<Value, String> {
    let data = graphql_query(
        repo,
        "query($project: ID!, $iid: String!) { project(fullPath: $project) { mergeRequest(iid: $iid) { userPermissions { createNote canApprove canMerge removeSourceBranch } } } }",
        &merge_request_variables(repo, id),
    )?;
    data.pointer("/project/mergeRequest/userPermissions")
        .filter(|flags| flags.is_object())
        .cloned()
        .ok_or_else(|| "Permessi della merge request non disponibili su GitLab.".into())
}

pub(super) fn graphql_query(
    repo: &Repository,
    query: &str,
    variables: &Value,
) -> Result<Value, String> {
    let mut url = Url::parse(GRAPHQL).expect("valid GitLab GraphQL URL");
    url.query_pairs_mut()
        .append_pair("query", query)
        .append_pair("variables", &variables.to_string());
    graphql_data(repo.json_url(&url)?)
}

fn merge_request_variables(repo: &Repository, id: &str) -> Value {
    json!({ "project": format!("{}/{}", repo.owner, repo.name), "iid": id })
}

fn graphql_data(response: Value) -> Result<Value, String> {
    check_graphql_errors(&response)?;
    response
        .get("data")
        .filter(|data| data.is_object())
        .cloned()
        .ok_or_else(|| "Risposta GraphQL di GitLab non valida.".into())
}

fn check_graphql_errors(response: &Value) -> Result<(), String> {
    if response["errors"]
        .as_array()
        .is_some_and(|errors| !errors.is_empty())
    {
        let error = provider_error_message(response);
        return Err(if error.is_empty() {
            "GitLab ha rifiutato la richiesta.".into()
        } else {
            error.chars().take(500).collect()
        });
    }
    Ok(())
}

fn current_request(
    repo: &Repository,
    id: &str,
    sha: &str,
    target: Option<&str>,
) -> Result<Value, String> {
    crate::history::check_sha(sha)?;
    let current = repo.json(&[MERGE_REQUESTS, id], &[])?;
    if !review_head_matches(Provider::GitLab, &current, sha, target) {
        return Err(
            "La merge request è cambiata. Aggiorna l’elenco e ricontrolla le modifiche.".into(),
        );
    }
    Ok(current)
}

pub(super) fn merge_preview(
    repo: &Repository,
    id: &str,
    sha: &str,
    target: Option<&str>,
) -> Result<MergePreview, String> {
    let current = current_request(repo, id, sha, target)?;
    let mut preview = merge_requirements(&current);
    if preview.blockers.is_empty() && !preview.checks.iter().any(|check| check.blocking) {
        preview.can_delete = can_delete_source(repo, id, &current, sha);
    }
    Ok(preview)
}

fn merge_requirements(current: &Value) -> MergePreview {
    let mut result = MergePreview {
        source: string(current, "/source_branch"),
        target: string(current, "/target_branch"),
        ..Default::default()
    };
    if current.pointer("/user/can_merge") == Some(&Value::Bool(false)) {
        result
            .blockers
            .push("L’account GitLab non può eseguire il merge su questo branch.".into());
    }

    let detailed_status = string(current, "/detailed_merge_status");
    if current["draft"] == true
        || current["work_in_progress"] == true
        || detailed_status == "draft_status"
    {
        result
            .blockers
            .push("La merge request è ancora in bozza.".into());
    }
    if current["has_conflicts"] == true || detailed_status == "conflict" {
        result
            .blockers
            .push("La merge request contiene conflitti di merge.".into());
    }

    let pipeline_required = matches!(
        detailed_status.as_str(),
        "ci_must_pass" | "ci_still_running" | "security_policy_pipeline_check"
    );
    let pipeline_status = string(current, "/head_pipeline/status");
    if pipeline_required || (detailed_status == "mergeable" && !pipeline_status.is_empty()) {
        result.checks.push(MergeCheck {
            name: match detailed_status.as_str() {
                "security_policy_pipeline_check" => "Pipeline richieste dalle regole di sicurezza",
                "ci_must_pass" if pipeline_status.is_empty() => "Pipeline obbligatoria assente",
                _ => "Pipeline GitLab CI/CD",
            }
            .into(),
            state: if pipeline_status.is_empty() && detailed_status == "ci_still_running" {
                "running".into()
            } else {
                pipeline_status
            },
            required: pipeline_required,
            blocking: pipeline_required,
        });
    }

    let reason = match detailed_status.as_str() {
        "mergeable"
        | "draft_status"
        | "conflict"
        | "ci_must_pass"
        | "ci_still_running"
        | "security_policy_pipeline_check" => None,
        "approvals_syncing" | "checking" | "preparing" | "unchecked" => {
            Some("GitLab sta ancora verificando i requisiti. Aggiorna la merge request.")
        }
        "not_approved" => Some("Mancano le approvazioni richieste da GitLab."),
        "requested_changes" => Some("Uno o più revisori hanno chiesto modifiche."),
        "discussions_not_resolved" => Some("Risolvi le discussioni ancora aperte."),
        "need_rebase" => Some("Esegui il rebase del branch sorgente sulla destinazione."),
        "commits_status" => Some("Il branch sorgente deve esistere e contenere commit da unire."),
        "merge_request_blocked" => Some("Un’altra merge request blocca il merge."),
        "merge_time" => Some("GitLab consentirà il merge all’ora programmata."),
        "not_open" => Some("La merge request è chiusa."),
        "jira_association_missing" => {
            Some("La merge request deve fare riferimento a un issue Jira.")
        }
        "security_policy_violations" => Some("Le regole di sicurezza GitLab bloccano il merge."),
        "status_checks_must_pass" => Some("I controlli di stato GitLab devono essere superati."),
        "locked_paths" | "locked_lfs_files" => {
            Some("Sblocca i file o i percorsi bloccati per eseguire il merge.")
        }
        "title_regex" => Some("Il titolo non rispetta le regole del progetto GitLab."),
        _ => {
            result.warning = Some(if detailed_status.is_empty() {
                "Stato di merge non disponibile. GitLab verificherà i requisiti al merge.".into()
            } else {
                format!(
                    "Stato di merge GitLab non riconosciuto ({detailed_status}). GitLab verificherà i requisiti al merge."
                )
            });
            None
        }
    };
    if let Some(reason) = reason {
        result.blockers.push(reason.into());
    }
    result
}

fn same_project_source(current: &Value) -> Option<&str> {
    let source_project = current["source_project_id"].as_u64()?;
    let target_project = current["target_project_id"].as_u64()?;
    let source = current["source_branch"].as_str()?;
    let target = current["target_branch"].as_str()?;
    (source_project == target_project
        && source_project > 0
        && !source.is_empty()
        && !target.is_empty()
        && source != target)
        .then_some(source)
}

fn can_delete_source(repo: &Repository, id: &str, current: &Value, sha: &str) -> bool {
    let Some(source) = same_project_source(current) else {
        return false;
    };
    let Ok(branch) = repo.json(&["repository", "branches", source], &[]) else {
        return false;
    };
    branch_can_be_deleted(&branch, source, sha)
        && permission_flags(repo, id).is_ok_and(|flags| flags["removeSourceBranch"] == true)
}

fn branch_can_be_deleted(branch: &Value, source: &str, sha: &str) -> bool {
    branch["name"] == source
        && branch["default"] == false
        && branch["protected"] == false
        && branch["commit"]["id"] == sha
}

pub(super) fn review(
    repo: &Repository,
    id: &str,
    review: &PullReview,
    body: &str,
) -> Result<ReviewOutcome, String> {
    let action = review.action.as_str();
    if action == "comment" {
        if body.is_empty() {
            return Err("Scrivi il testo del commento.".into());
        }
        let message = post_note(repo, id, &plain_markdown(body))?;
        return Ok(ReviewOutcome {
            message: message.into(),
            merged: false,
            comment_pending: None,
        });
    }
    if !matches!(action, "approve" | "request_changes" | "merge") {
        return Err("Azione di review non valida.".into());
    }
    let sha = review.sha.as_str();
    let target = review.target.as_deref();
    if action == "merge" && !review.strategy.is_empty() {
        return Err("GitLab usa il metodo di merge configurato nel progetto.".into());
    }
    let current = current_request(repo, id, sha, target)?;
    if action == "merge" {
        let preview = merge_requirements(&current);
        if let Some(reason) = preview.blockers.first() {
            return Err(reason.clone());
        }
        if let Some(check) = preview.checks.iter().find(|check| check.blocking) {
            return Err(format!("Merge bloccato dal check «{}».", check.name));
        }
        if review.delete_source && !can_delete_source(repo, id, &current, sha) {
            return Err("GitLab non consente di eliminare questo branch sorgente.".into());
        }
        return merge(repo, id, sha, review.delete_source);
    }

    let mut message = if action == "approve" {
        write_request(
            repo,
            "POST",
            &[MERGE_REQUESTS, id, "approve"],
            &json!({ "sha": sha }),
        )?;
        "Approvazione inviata.".to_owned()
    } else {
        request_changes(repo, id)?;
        "Richiesta di modifiche inviata.".to_owned()
    };
    let mut comment_pending = None;
    if !body.is_empty() {
        match post_note(repo, id, &plain_markdown(body)) {
            Ok(note) => message.push_str(&format!(" {note}")),
            Err(error) => {
                comment_pending = Some(true);
                message.push_str(&format!(
                    " Esito del commento da verificare nella discussione. {error}"
                ));
            }
        }
    }
    Ok(ReviewOutcome {
        message,
        merged: false,
        comment_pending,
    })
}

// GitLab executes quick actions in Markdown. Its commands start at the beginning of a line.
pub(super) fn plain_markdown(body: &str) -> String {
    let body = body.replace('\r', "");
    let mut escaped = String::with_capacity(body.len());
    for line in body.split_inclusive('\n') {
        if let Some(command) = line.strip_prefix('/') {
            let name = command.split_whitespace().next().unwrap_or_default();
            if !name.is_empty()
                && name
                    .bytes()
                    .all(|byte| byte.is_ascii_alphabetic() || byte == b'_')
            {
                escaped.push('\\');
            }
        }
        escaped.push_str(line);
    }
    escaped
}

fn post_note(repo: &Repository, id: &str, body: &str) -> Result<&'static str, String> {
    let response = write_request(
        repo,
        "POST",
        &[MERGE_REQUESTS, id, "notes"],
        &json!({ "body": body }),
    )?;
    let note: Value = serde_json::from_str(&response).map_err(
        |_| "Risposta del commento non leggibile. Controlla la discussione prima di riprovare.",
    )?;
    if note["awardable_type"] == "MergeRequest" {
        return Ok("Reazione pubblicata.");
    }
    if note["id"].as_u64().is_some() && note["body"].is_string() {
        return Ok("Commento pubblicato.");
    }
    Err("Pubblicazione del commento non confermata da GitLab. Controlla la discussione prima di riprovare.".into())
}

fn request_changes(repo: &Repository, id: &str) -> Result<(), String> {
    let url = Url::parse(GRAPHQL).expect("valid GitLab GraphQL URL");
    let payload = json!({
        "query": "mutation($project: ID!, $iid: String!) { mergeRequestRequestChanges(input: { projectPath: $project, iid: $iid }) { mergeRequest { iid } errors } }",
        "variables": merge_request_variables(repo, id),
    });
    let body = repo.request_url("POST", &url, false, "application/json", Some(&payload))?;
    let response = serde_json::from_str(&body).map_err(
        |_| "Risposta della review non leggibile. Aggiorna la merge request prima di riprovare.",
    )?;
    confirm_request_changes(graphql_data(response)?)
}

fn confirm_request_changes(data: Value) -> Result<(), String> {
    let result = &data["mergeRequestRequestChanges"];
    check_graphql_errors(result)?;
    if !result["mergeRequest"]["iid"].is_string() {
        return Err("GitLab non ha confermato la richiesta di modifiche.".into());
    }
    Ok(())
}

fn merge(
    repo: &Repository,
    id: &str,
    sha: &str,
    delete_source: bool,
) -> Result<ReviewOutcome, String> {
    let response = write_request(
        repo,
        "PUT",
        &[MERGE_REQUESTS, id, "merge"],
        &json!({ "sha": sha, "should_remove_source_branch": delete_source }),
    )?;
    let outcome: Value = serde_json::from_str(&response).map_err(
        |_| "Risposta del merge non leggibile. Aggiorna la merge request prima di riprovare.",
    )?;
    if outcome["state"] != "merged" {
        return Err(
            "Merge non confermato da GitLab. Aggiorna la merge request prima di riprovare.".into(),
        );
    }
    Ok(ReviewOutcome {
        message: if delete_source {
            "Merge completato. Eliminazione del branch richiesta a GitLab."
        } else {
            "Merge completato."
        }
        .into(),
        merged: true,
        comment_pending: None,
    })
}

fn write_request(
    repo: &Repository,
    method: &str,
    endpoint: &[&str],
    payload: &Value,
) -> Result<String, String> {
    repo.request_url(
        method,
        &repo.api(endpoint, &[]),
        false,
        "application/json",
        Some(payload),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mergeability_blocks_provider_requirements_but_not_optional_pipelines() {
        let mut current = json!({
            "detailed_merge_status": "mergeable",
            "head_pipeline": { "status": "failed" },
            "user": { "can_merge": true },
        });
        let preview = merge_requirements(&current);
        assert!(preview.blockers.is_empty());
        assert!(!preview.checks[0].blocking);
        assert!(!preview.checks[0].required);

        for state in [
            "ci_must_pass",
            "ci_still_running",
            "security_policy_pipeline_check",
        ] {
            current["detailed_merge_status"] = json!(state);
            let preview = merge_requirements(&current);
            assert!(preview.checks[0].required);
            assert!(preview.checks[0].blocking);
        }
        for state in [
            "not_approved",
            "requested_changes",
            "conflict",
            "draft_status",
            "checking",
            "status_checks_must_pass",
        ] {
            current["detailed_merge_status"] = json!(state);
            assert_eq!(merge_requirements(&current).blockers.len(), 1, "{state}");
        }
        current["detailed_merge_status"] = json!("unknown_future_status");
        let preview = merge_requirements(&current);
        assert!(preview.blockers.is_empty());
        assert!(preview.warning.is_some());
        current["detailed_merge_status"] = json!("mergeable");
        current["user"]["can_merge"] = json!(false);
        current["draft"] = json!(true);
        current["has_conflicts"] = json!(true);
        assert_eq!(merge_requirements(&current).blockers.len(), 3);
    }

    #[test]
    fn only_a_distinct_branch_in_the_same_known_project_is_a_deletion_candidate() {
        let mut current = json!({
            "source_project_id": 1,
            "target_project_id": 1,
            "source_branch": "topic/review",
            "target_branch": "main",
        });
        assert_eq!(same_project_source(&current), Some("topic/review"));
        current["source_project_id"] = json!(2);
        assert_eq!(same_project_source(&current), None);
        current["source_project_id"] = Value::Null;
        assert_eq!(same_project_source(&current), None);
        current["source_project_id"] = json!(1);
        current["source_branch"] = json!("main");
        assert_eq!(same_project_source(&current), None);
    }

    #[test]
    fn deletion_requires_an_unprotected_non_default_branch_at_the_reviewed_tip() {
        let mut branch = json!({
            "name": "review/branch",
            "default": false,
            "protected": false,
            "commit": { "id": "reviewed" },
        });
        assert!(branch_can_be_deleted(&branch, "review/branch", "reviewed"));
        assert!(!branch_can_be_deleted(&branch, "other/branch", "reviewed"));
        assert!(!branch_can_be_deleted(&branch, "review/branch", "old"));
        branch["default"] = json!(true);
        assert!(!branch_can_be_deleted(&branch, "review/branch", "reviewed"));
        branch["default"] = json!(false);
        branch["protected"] = json!(true);
        assert!(!branch_can_be_deleted(&branch, "review/branch", "reviewed"));
        branch["protected"] = Value::Null;
        assert!(!branch_can_be_deleted(&branch, "review/branch", "reviewed"));
    }

    #[test]
    fn gitlab_reviews_bind_to_the_open_merge_request_and_requested_target() {
        let mut current = json!({ "sha": "reviewed", "target_branch": "main", "state": "opened" });
        assert!(review_head_matches(
            Provider::GitLab,
            &current,
            "reviewed",
            Some("main")
        ));
        assert!(!review_head_matches(
            Provider::GitLab,
            &current,
            "stale",
            Some("main")
        ));
        assert!(!review_head_matches(
            Provider::GitLab,
            &current,
            "reviewed",
            Some("other")
        ));
        current["state"] = json!("merged");
        assert!(!review_head_matches(
            Provider::GitLab,
            &current,
            "reviewed",
            Some("main")
        ));
    }

    #[test]
    fn change_requests_require_confirmation_and_interpret_graphql_errors() {
        let top_error = json!({ "data": null, "errors": [{ "message": "Token lacks scope" }] });
        assert_eq!(graphql_data(top_error), Err("Token lacks scope".into()));
        let nested_error = json!({ "mergeRequestRequestChanges": { "errors": ["Invalid permissions"], "mergeRequest": { "iid": "1" } } });
        assert_eq!(
            confirm_request_changes(nested_error),
            Err("Invalid permissions".into())
        );
        assert!(confirm_request_changes(json!({ "mergeRequestRequestChanges": null })).is_err());
        assert!(confirm_request_changes(json!({ "mergeRequestRequestChanges": { "errors": [], "mergeRequest": { "iid": "1" } } })).is_ok());
    }

    #[test]
    fn comment_text_does_not_execute_quick_actions() {
        assert_eq!(
            plain_markdown(
                "Confermo la prova.\r\n/close\n/MERGE\n/label ~test\n`/reopen`\n  /reopen\n/path/to/file"
            ),
            "Confermo la prova.\n\\/close\n\\/MERGE\n\\/label ~test\n`/reopen`\n  /reopen\n/path/to/file"
        );
    }
}
