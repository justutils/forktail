use progressive_delivery_desktop::projects::{import_projects, scan_repositories};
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
