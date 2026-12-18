//! Summary of a pull request for its page: state, branches, description, reviewers and labels.

use crate::i18n::message;
use super::{gitlab_actions, pull_id, status, string, Provider, Repository};
use serde::Serialize;
use serde_json::Value;
use url::Url;

#[derive(Serialize, Default, Debug, PartialEq)]
pub struct Person {
    name: String,
    /// APPROVED, CHANGES_REQUESTED, REVIEWED or PENDING.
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
    #[serde(skip_serializing_if = "Option::is_none")]
    permissions: Option<gitlab_actions::PullPermissions>,
}

pub fn pull_overview(repo: &Repository, id: &str) -> Result<PullOverview, String> {
    pull_id(id)?;
    match repo.provider {
        Provider::GitHub => github(repo, id),
        Provider::Bitbucket => bitbucket(repo, id),
        Provider::GitLab => gitlab(repo, id),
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
        .ok_or_else(|| message("github_reviews_unavailable").into())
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

fn gitlab(repo: &Repository, id: &str) -> Result<PullOverview, String> {
    let pr = repo.json(&["merge_requests", id], &[("with_labels_details", "true")])?;
    let reviewers = if pr["reviewers"]
        .as_array()
        .is_some_and(|rows| !rows.is_empty())
    {
        repo.json(&["merge_requests", id, "reviewers"], &[("per_page", "100")])
            .unwrap_or_default()
    } else {
        Value::Null
    };
    let approvals = repo
        .json(&["merge_requests", id, "approvals"], &[])
        .unwrap_or_default();
    let extra = gitlab_actions::overview_details(repo, id).unwrap_or_default();
    gitlab_overview(&pr, &reviewers, &approvals, &extra)
}

fn gitlab_overview(
    pr: &Value,
    detail: &Value,
    approvals: &Value,
    extra: &Value,
) -> Result<PullOverview, String> {
    let draft = pr["draft"].as_bool().or(pr["work_in_progress"].as_bool()) == Some(true);
    let state = match pr["state"].as_str() {
        Some("merged") => "merged",
        Some("closed" | "locked") => "closed",
        Some("opened") if draft => "draft",
        Some("opened") => "open",
        _ => return Err(message("gitlab_mr_state_invalid").into()),
    };
    let mut reviewers = Vec::new();
    for user in gitlab_array(&pr["reviewers"]) {
        gitlab_reviewer(&mut reviewers, user, "PENDING");
    }
    for reviewer in gitlab_array(detail) {
        let state = match reviewer["state"].as_str() {
            Some("approved") => "APPROVED",
            Some("requested_changes") => "CHANGES_REQUESTED",
            Some("reviewed") => "REVIEWED",
            _ => "PENDING",
        };
        gitlab_reviewer(&mut reviewers, &reviewer["user"], state);
    }
    for approval in gitlab_array(&approvals["approved_by"]) {
        gitlab_reviewer(&mut reviewers, &approval["user"], "APPROVED");
    }
    let reviewers: Vec<_> = reviewers.into_iter().map(|(_, person)| person).collect();
    let merge_status = pr["detailed_merge_status"].as_str();
    let required_approvals = count(approvals, "approvals_required");
    let any_approved = reviewers.iter().any(|person| person.state == "APPROVED");
    let review = if merge_status == Some("requested_changes")
        || reviewers
            .iter()
            .any(|person| person.state == "CHANGES_REQUESTED")
    {
        Some("CHANGES_REQUESTED".into())
    } else if merge_status == Some("not_approved")
        || count(approvals, "approvals_left").is_some_and(|left| left > 0)
    {
        Some("REVIEW_REQUIRED".into())
    } else if approvals["approved"] != false
        && (any_approved
            || approvals["approved"] == true && required_approvals.is_some_and(|n| n > 0))
    {
        Some("APPROVED".into())
    } else {
        None
    };
    let current_diff = pr["sha"]
        .as_str()
        .is_some_and(|sha| extra["diffHeadSha"].as_str() == Some(sha));
    let mut overview = PullOverview {
        title: string(pr, "/title"),
        state: state.into(),
        author: gitlab_name(&pr["author"]),
        source: string(pr, "/source_branch"),
        target: string(pr, "/target_branch"),
        created_at: string(pr, "/created_at"),
        description: string(pr, "/description"),
        review,
        required_approvals,
        reviewers,
        assignees: gitlab_array(&pr["assignees"])
            .iter()
            .map(gitlab_name)
            .filter(|name| !name.is_empty())
            .collect(),
        labels: gitlab_array(&pr["labels"])
            .iter()
            .filter_map(|row| {
                let name = row
                    .as_str()
                    .map_or_else(|| string(row, "/name"), str::to_owned);
                let color = string(row, "/color").trim_start_matches('#').to_owned();
                (!name.is_empty()).then_some(Label { name, color })
            })
            .collect(),
        milestone: Some(string(pr, "/milestone/title")).filter(|title| !title.is_empty()),
        permissions: gitlab_actions::permissions(&extra["userPermissions"]),
        ..Default::default()
    };
    if current_diff {
        overview.commits = count(extra, "commitCount");
        overview.additions = count(&extra["diffStatsSummary"], "additions");
        overview.deletions = count(&extra["diffStatsSummary"], "deletions");
    }
    Ok(overview)
}

fn gitlab_array(rows: &Value) -> &[Value] {
    rows.as_array().map(Vec::as_slice).unwrap_or_default()
}

fn gitlab_name(user: &Value) -> String {
    status(user, &["/name", "/username"])
}

fn gitlab_reviewer(reviewers: &mut Vec<(String, Person)>, user: &Value, state: &str) {
    let name = gitlab_name(user);
    if name.is_empty() {
        return;
    }
    let key = user["id"].as_u64().map_or_else(
        || status(user, &["/username", "/name"]),
        |id| id.to_string(),
    );
    if let Some((_, person)) = reviewers.iter_mut().find(|(existing, _)| *existing == key) {
        // Keep the explicit reviewer state when the separate approval list still contains the user.
        if person.state != "CHANGES_REQUESTED" {
            person.state = state.into();
        }
    } else {
        reviewers.push((
            key,
            Person {
                name,
                state: state.into(),
            },
        ));
    }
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

    #[test]
    fn gitlab_overview_retains_reviewers_and_distinguishes_review_from_approval() {
        let pr = serde_json::json!({
            "state": "opened",
            "draft": true,
            "title": "Configura build",
            "author": { "name": "Ada", "username": "ada" },
            "reviewers": [
                { "id": 7, "name": "Teo", "username": "teo" },
                { "id": 8, "name": "Mia", "username": "mia" }
            ],
            "assignees": [{ "username": "bea" }],
            "labels": ["backend", { "name": "In review", "color": "#12ab34" }],
            "milestone": { "title": "December" }
        });
        let detail = serde_json::json!([
            { "user": { "id": 7, "username": "teo" }, "state": "requested_changes" },
            { "user": { "id": 8, "username": "mia" }, "state": "reviewed" }
        ]);
        let approvals = serde_json::json!({
            "approvals_required": 2,
            "approvals_left": 0,
            "approved": true,
            "approved_by": [
                { "user": { "id": 7, "name": "Teo", "username": "teo" } },
                { "user": { "id": 9, "name": "Ivo", "username": "ivo" } }
            ]
        });
        let overview = gitlab_overview(&pr, &detail, &approvals, &Value::Null).unwrap();
        assert_eq!(overview.author, "Ada");
        assert_eq!(overview.state, "draft");
        assert_eq!(overview.review.as_deref(), Some("CHANGES_REQUESTED"));
        assert_eq!(overview.required_approvals, Some(2));
        assert_eq!(
            overview
                .reviewers
                .iter()
                .map(|person| person.state.as_str())
                .collect::<Vec<_>>(),
            vec!["CHANGES_REQUESTED", "REVIEWED", "APPROVED"]
        );
        assert_eq!(overview.assignees, ["bea"]);
        assert_eq!(overview.labels[1].color, "12ab34");
        assert_eq!(overview.milestone.as_deref(), Some("December"));
    }

    #[test]
    fn gitlab_zero_required_approvals_does_not_imply_review() {
        let pr = serde_json::json!({ "state": "merged", "draft": true });
        let approvals =
            serde_json::json!({ "approvals_required": 0, "approvals_left": 0, "approved": true });
        let overview = gitlab_overview(&pr, &Value::Null, &approvals, &Value::Null).unwrap();
        assert_eq!(overview.state, "merged");
        assert_eq!(overview.review, None);
        assert_eq!(overview.required_approvals, Some(0));
    }

    #[test]
    fn gitlab_overview_uses_current_diff_stats_and_distinguishes_missing_permissions() {
        let sha = "0123456789abcdef0123456789abcdef01234567";
        let pr = serde_json::json!({ "state": "opened", "sha": sha });
        let extra = serde_json::json!({
            "diffHeadSha": sha,
            "commitCount": 2,
            "diffStatsSummary": { "additions": 40, "deletions": 7 },
            "userPermissions": { "createNote": true, "canApprove": false, "canMerge": false }
        });
        let overview = gitlab_overview(&pr, &Value::Null, &Value::Null, &extra).unwrap();
        assert_eq!(
            (overview.commits, overview.additions, overview.deletions),
            (Some(2), Some(40), Some(7))
        );
        assert_eq!(
            serde_json::to_value(overview.permissions).unwrap(),
            serde_json::json!({"can_comment": true, "can_approve": false, "can_request_changes": false, "can_merge": false}),
        );
        let extra = serde_json::json!({
            "diffHeadSha": "old-head",
            "commitCount": 1,
            "userPermissions": { "createNote": true, "canApprove": false }
        });
        let overview = gitlab_overview(&pr, &Value::Null, &Value::Null, &extra).unwrap();
        assert_eq!(overview.commits, None);
        assert_eq!(overview.permissions, None);
    }
}
