use progressive_delivery_desktop::projects::{add_remote_projects, list_projects, missing, relocate_project, remove_project};
use std::{fs, path::PathBuf, process::Command};

#[test]
fn remote_projects_are_registered_without_a_folder() {
    let base = std::env::temp_dir().join(format!("pd-remote-projects-{}", std::process::id()));
    let _ = fs::remove_dir_all(&base);
    let store = base.join("state/projects.json");
    let added = add_remote_projects(&store, vec!["https://github.com/me/app.git".into()], " Seguiti ").unwrap();
    assert_eq!(added.len(), 1);
    assert_eq!(added[0].path, PathBuf::from("remote:https://github.com/me/app"));
    assert_eq!((added[0].name.as_str(), added[0].provider.as_str(), added[0].group.as_str()), ("app", "GitHub", "Seguiti"));
    // Same repository written another way: no duplicate.
    let again = add_remote_projects(&store, vec!["https://GitHub.com/me/app".into(), "https://gitlab.com/g/sub/tool.git".into()], "").unwrap();
    assert_eq!(again.len(), 2);
    assert_eq!(again[1].path, PathBuf::from("remote:https://gitlab.com/g/sub/tool"));
    assert!(add_remote_projects(&store, vec!["https://example.com/me/app".into()], "").is_err());
    assert!(add_remote_projects(&store, vec!["/home/me/app".into()], "").is_err());
    assert!(missing(vec![again[0].path.clone()]).is_empty());

    // Cloned later: the entry moves to the folder and keeps group and place.
    let folder = base.join("work/app");
    fs::create_dir_all(&folder).unwrap();
    assert!(Command::new("git").args(["init", "-q"]).current_dir(&folder).status().unwrap().success());
    let (moved, found) = relocate_project(&store, &again[0].path, &folder).unwrap();
    assert_eq!(found, progressive_delivery_desktop::paths::canonical(&folder).unwrap());
    assert_eq!(moved[0].path, found);
    assert_eq!(moved[0].group, "Seguiti");
    assert_eq!(list_projects(&store).unwrap().len(), 2);
    remove_project(&store, &again[1].path).unwrap();
    fs::remove_dir_all(&base).unwrap();
}
