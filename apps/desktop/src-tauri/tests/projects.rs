use progressive_delivery_desktop::projects::{import_projects, missing, relocate_project, reorder_projects, scan_repositories};
use std::{fs, process::Command};

#[test]
fn imported_paths_are_canonical_and_existing_groups_are_preserved() {
    let base = std::env::temp_dir().join(format!("pd-projects-{}", std::process::id()));
    let working = base.join("working");
    let repo = working.join("My Repo");
    fs::create_dir_all(&repo).unwrap();
    assert!(
        Command::new("git")
            .args(["init", "-q"])
            .current_dir(&repo)
            .status()
            .unwrap()
            .success()
    );
    let store = base.join("state/projects.json");
    let first = import_projects(&store, vec![repo.clone()], "Lavoro").unwrap();
    assert_eq!(first[0].group, "Lavoro");
    let second = import_projects(&store, vec![working.join("./My Repo")], "Personali").unwrap();
    assert_eq!(second.len(), 1);
    assert_eq!(second[0].group, "Lavoro");
    let nested = repo.join("vendor/nested");
    fs::create_dir_all(&nested).unwrap();
    assert!(
        Command::new("git")
            .args(["init", "-q"])
            .current_dir(&nested)
            .status()
            .unwrap()
            .success()
    );
    let candidates = scan_repositories(&store, &working).unwrap();
    assert_eq!(candidates.len(), 1);
    assert!(candidates[0].imported);
    assert_eq!(candidates[0].relative_path, std::path::Path::new("My Repo"));
    let direct = scan_repositories(&store, &repo).unwrap();
    assert_eq!(direct.len(), 1);
    assert!(direct[0].relative_path.as_os_str().is_empty());
    fs::remove_dir_all(base).unwrap();
}

#[test]
fn initializes_a_repository_and_preserves_existing_files() {
    let fixture = tempfile::tempdir().unwrap();
    let path = fixture.path().join("project");
    fs::create_dir(&path).unwrap();
    fs::write(path.join("notes.txt"), "hello").unwrap();
    let created = progressive_delivery_desktop::projects::initialize(&path).unwrap();
    assert!(created.join(".git").is_dir());
    assert_eq!(fs::read_to_string(path.join("notes.txt")).unwrap(), "hello");
    assert!(progressive_delivery_desktop::projects::initialize(&path.join("nested")).is_err());
}

#[test]
fn refreshes_imported_provider_from_named_and_ssh_remotes() {
    use progressive_delivery_desktop::projects::{list_projects, refresh_providers};

    let fixture = tempfile::tempdir().unwrap();
    let repo = fixture.path().join("repo");
    fs::create_dir(&repo).unwrap();
    let git = |args: &[&str]| {
        assert!(
            Command::new("git")
                .current_dir(&repo)
                .args(args)
                .status()
                .unwrap()
                .success()
        );
    };
    git(&["init", "-q"]);
    let store = fixture.path().join("projects.json");
    assert_eq!(
        import_projects(&store, vec![repo.clone()], "").unwrap()[0].provider,
        "Git"
    );
    git(&[
        "remote",
        "add",
        "lavoro",
        "https://user:example@bitbucket.org/team/project.git",
    ]);
    assert_eq!(
        refresh_providers(list_projects(&store).unwrap())[0].provider,
        "Bitbucket"
    );
    git(&[
        "remote",
        "add",
        "origin",
        "ssh://git@altssh.bitbucket.org:443/team/project.git",
    ]);
    assert_eq!(
        refresh_providers(list_projects(&store).unwrap())[0].provider,
        "Bitbucket"
    );
    git(&["remote", "remove", "lavoro"]);
    git(&[
        "remote",
        "set-url",
        "origin",
        "git@ssh.bitbucket.org:team/project.git",
    ]);
    assert_eq!(
        refresh_providers(list_projects(&store).unwrap())[0].provider,
        "Bitbucket"
    );
}

#[test]
fn projects_can_be_reordered_but_not_changed() {
    let base = std::env::temp_dir().join(format!("pd-projects-order-{}", std::process::id()));
    let store = base.join("state/projects.json");
    let mut paths = Vec::new();
    for name in ["b", "a", "c"] {
        let repo = base.join(name);
        fs::create_dir_all(&repo).unwrap();
        assert!(Command::new("git").args(["init", "-q"]).current_dir(&repo).status().unwrap().success());
        paths.push(progressive_delivery_desktop::paths::canonical(&repo).unwrap());
    }
    import_projects(&store, paths.clone(), "Lavoro").unwrap();
    let order = vec![paths[1].clone(), paths[2].clone(), paths[0].clone()];
    let result = reorder_projects(&store, &order).unwrap();
    assert_eq!(result.iter().map(|project| project.path.clone()).collect::<Vec<_>>(), order);
    // Missing, repeated or unknown entries are refused and the saved order stays.
    assert!(reorder_projects(&store, &order[..2]).is_err());
    assert!(reorder_projects(&store, &[order[0].clone(), order[0].clone(), order[1].clone()]).is_err());
    assert!(reorder_projects(&store, &[order[0].clone(), order[1].clone(), base.join("x")]).is_err());
    let again = reorder_projects(&store, &order).unwrap();
    assert_eq!(again.len(), 3);
    fs::remove_dir_all(base).unwrap();
}

#[test]
fn folders_that_are_gone_or_no_longer_repositories_are_missing() {
    let base = std::env::temp_dir().join(format!("pd-missing-{}", std::process::id()));
    let repo = base.join("repo");
    let plain = base.join("plain");
    fs::create_dir_all(repo.join(".git")).unwrap();
    fs::create_dir_all(&plain).unwrap();
    let gone = base.join("gone");
    assert_eq!(missing(vec![repo.clone(), plain.clone(), gone.clone()]), [plain, gone]);
    fs::remove_dir_all(base).unwrap();
}

#[test]
fn a_moved_repository_keeps_its_group_and_place() {
    let base = std::env::temp_dir().join(format!("pd-relocate-{}", std::process::id()));
    let store = base.join("state/projects.json");
    let mut paths = Vec::new();
    for name in ["first", "second"] {
        let repo = base.join(name);
        fs::create_dir_all(&repo).unwrap();
        assert!(Command::new("git").args(["init", "-q"]).current_dir(&repo).status().unwrap().success());
        paths.push(progressive_delivery_desktop::paths::canonical(&repo).unwrap());
    }
    import_projects(&store, paths.clone(), "Lavoro").unwrap();
    let moved = base.join("renamed");
    fs::rename(&paths[0], &moved).unwrap();

    // Not a repository, or already listed: nothing changes.
    assert!(relocate_project(&store, &paths[0], &base).is_err());
    assert!(relocate_project(&store, &paths[0], &paths[1]).is_err());
    let (projects, found) = relocate_project(&store, &paths[0], &moved).unwrap();
    assert_eq!(found, progressive_delivery_desktop::paths::canonical(&moved).unwrap());
    assert_eq!((projects[0].path.clone(), projects[0].name.as_str(), projects[0].group.as_str()), (found, "renamed", "Lavoro"));
    assert_eq!(projects[1].path, paths[1]);
    fs::remove_dir_all(base).unwrap();
}
