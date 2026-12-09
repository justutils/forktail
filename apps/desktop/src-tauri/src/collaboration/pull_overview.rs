//! Summary of a pull request for its page: state, branches, description, reviewers and labels.

use super::{pull_id, status, string, Provider, Repository};
use serde::Serialize;
use serde_json::Value;
use url::Url;

#[derive(Serialize, Default, Debug, PartialEq)]
pub struct Person {
    name: String,
    /// APPROVED, CHANGES_REQUESTED or PENDING.
    state: String,
}

#[derive(Serialize, Default, Debug, PartialEq)]
pub struct Label {
    name: String,
    color: String,
}

#[derive(Serialize, Default, Debug, PartialEq)]
pub struct PullOverview {
    title: String,
    /// open, draft, merged or closed.
    state: String,
    author: String,
    source: String,
    target: String,
    commits: Option<u64>,
    additions: Option<u64>,
    deletions: Option<u64>,
    created_at: String,
    description: String,
    /// APPROVED, CHANGES_REQUESTED or REVIEW_REQUIRED, when the provider says.
    review: Option<String>,
    /// Approvals the branch rules ask for, when known.
    required_approvals: Option<u64>,
    reviewers: Vec<Person>,
    assignees: Vec<String>,
    labels: Vec<Label>,
    milestone: Option<String>,
}

pub fn pull_overview(repo: &Repository, id: &str) -> Result<PullOverview, String> {
    pull_id(id)?;
    match repo.provider {
        Provider::GitHub => github(repo, id),
        Provider::Bitbucket => bitbucket(repo, id),
        Provider::GitLab => Err("Riepilogo non disponibile per questo provider.".into()),
    }
}

fn count(value: &Value, key: &str) -> Option<u64> {
    value.get(key).and_then(Value::as_u64)
}

fn names(value: &Value, key: &str, field: &str) -> Vec<String> {
    value
        .get(key)
        .and_then(Value::as_array)
        .map(|rows| {
            rows.iter()
                .map(|row| string(row, field))
                .filter(|name| !name.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

fn github_state(pr: &Value) -> &'static str {
    if pr["merged"] == true || pr.get("merged_at").is_some_and(|date| !date.is_null()) {
        "merged"
    } else if string(pr, "/state") == "closed" {
        "closed"
    } else if pr["draft"] == true {
        "draft"
    } else {
        "open"
    }
}

fn github(repo: &Repository, id: &str) -> Result<PullOverview, String> {
    let pr = repo.json(&["pulls", id], &[])?;
    let mut overview = PullOverview {
        title: string(&pr, "/title"),
        state: github_state(&pr).into(),
        author: string(&pr, "/user/login"),
        source: string(&pr, "/head/ref"),
        target: string(&pr, "/base/ref"),
        commits: count(&pr, "commits"),
        additions: count(&pr, "additions"),
        deletions: count(&pr, "deletions"),
        created_at: string(&pr, "/created_at"),
        description: string(&pr, "/body"),
        assignees: names(&pr, "assignees", "/login"),
        milestone: Some(string(&pr, "/milestone/title")).filter(|title| !title.is_empty()),
        labels: pr
            .get("labels")
            .and_then(Value::as_array)
            .map(|rows| {
                rows.iter()
                    .map(|row| Label {
                        name: string(row, "/name"),
                        color: string(row, "/color"),
                    })
                    .collect()
            })
            .unwrap_or_default(),
        reviewers: names(&pr, "requested_reviewers", "/login")
            .into_iter()
            .map(|name| Person {
                name,
                state: "PENDING".into(),
            })
            .collect(),
        ..Default::default()
    };
    // Review decision and the approvals asked by the branch rules (GraphQL). Optional:
    // without the permission to read the rules the page simply omits them.
    if let Ok(extra) = github_reviews(repo, id) {
        overview.review = Some(string(&extra, "/reviewDecision")).filter(|value| !value.is_empty());
        overview.required_approvals =
            extra.pointer("/baseRef/branchProtectionRule/requiredApprovingReviewCount").and_then(Value::as_u64);
        if let Some(nodes) = extra
            .pointer("/latestOpinionatedReviews/nodes")
            .and_then(Value::as_array)
        {
            for node in nodes {
                let name = string(node, "/author/login");
                let state = string(node, "/state");
                if name.is_empty() || !matches!(state.as_str(), "APPROVED" | "CHANGES_REQUESTED") {
                    continue;
                }
                overview.reviewers.retain(|person| person.name != name);
                overview.reviewers.push(Person { name, state });
            }
        }
    }
    Ok(overview)
}

fn github_reviews(repo: &Repository, id: &str) -> Result<Value, String> {
    let number = id.parse::<i32>().map_err(|error| error.to_string())?;
    let payload = serde_json::json!({
        "query": "query($owner: String!, $repo: String!, $number: Int!) { repository(owner: $owner, name: $repo) { pullRequest(number: $number) { reviewDecision latestOpinionatedReviews(first: 30) { nodes { state author { login } } } baseRef { branchProtectionRule { requiredApprovingReviewCount } } } } }",
        "variables": { "owner": repo.owner, "repo": repo.name, "number": number },
    });
    let url = Url::parse("https://api.github.com/graphql").expect("valid GraphQL URL");
    let body = repo.request_url("POST", &url, false, "application/json", Some(&payload))?;
    let data: Value = serde_json::from_str(&body).map_err(|error| error.to_string())?;
    data.pointer("/data/repository/pullRequest")
        .filter(|pr| pr.is_object())
        .cloned()
        .ok_or_else(|| "Revisioni GitHub non disponibili.".into())
}

fn bitbucket(repo: &Repository, id: &str) -> Result<PullOverview, String> {
    let pr = repo.json(&["pullrequests", id], &[])?;
    let state = match string(&pr, "/state").as_str() {
        "MERGED" => "merged",
        "DECLINED" | "SUPERSEDED" => "closed",
        _ if pr["draft"] == true => "draft",
        _ => "open",
    };
    let reviewers = pr
        .get("participants")
        .and_then(Value::as_array)
        .map(|rows| {
            rows.iter()
                .filter(|row| string(row, "/role") == "REVIEWER")
                .map(|row| Person {
                    name: status(row, &["/user/display_name", "/user/nickname"]),
                    state: if row["approved"] == true {
                        "APPROVED"
                    } else if string(row, "/state") == "changes_requested" {
                        "CHANGES_REQUESTED"
                    } else {
                        "PENDING"
                    }
                    .into(),
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let approved = reviewers.iter().filter(|person| person.state == "APPROVED").count();
    let changes = reviewers.iter().any(|person| person.state == "CHANGES_REQUESTED");
    Ok(PullOverview {
        title: string(&pr, "/title"),
        state: state.into(),
        author: status(&pr, &["/author/display_name", "/author/nickname"]),
        source: string(&pr, "/source/branch/name"),
        target: string(&pr, "/destination/branch/name"),
        created_at: string(&pr, "/created_on"),
        description: string(&pr, "/description"),
        review: if changes {
            Some("CHANGES_REQUESTED".into())
        } else if approved > 0 {
            Some("APPROVED".into())
        } else if reviewers.is_empty() {
            None
        } else {
            Some("REVIEW_REQUIRED".into())
        },
        reviewers,
        ..Default::default()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn github_state_distinguishes_merged_closed_draft_and_open() {
        let state = |value: Value| github_state(&value);
        assert_eq!(state(serde_json::json!({ "state": "open" })), "open");
        assert_eq!(state(serde_json::json!({ "state": "open", "draft": true })), "draft");
        assert_eq!(state(serde_json::json!({ "state": "closed" })), "closed");
        assert_eq!(
            state(serde_json::json!({ "state": "closed", "merged_at": "2026-01-01T00:00:00Z" })),
            "merged"
        );
    }

    #[test]
    fn names_skips_missing_fields() {
        let value = serde_json::json!({ "assignees": [{ "login": "a" }, {}, { "login": "b" }] });
        assert_eq!(names(&value, "assignees", "/login"), vec!["a", "b"]);
        assert!(names(&value, "labels", "/name").is_empty());
    }
}
