use progressive_delivery_desktop::paths::{canonical, from_git, join_git, simplified};
use std::path::{Path, PathBuf};

#[test]
fn git_relative_paths_use_native_separators() {
    assert_eq!(join_git(Path::new("base"), "lib/sub"), Path::new("base").join("lib").join("sub"));
    assert_eq!(join_git(Path::new("base"), "lib//sub/"), Path::new("base").join("lib").join("sub"));
    let canonical_temp = canonical(&std::env::temp_dir()).unwrap();
    assert!(canonical_temp.is_absolute());
    assert!(!canonical_temp.to_string_lossy().starts_with(r"\\?\"));
}

#[cfg(not(windows))]
#[test]
fn unix_paths_are_left_alone() {
    assert_eq!(from_git("/home/me/linked tree"), PathBuf::from("/home/me/linked tree"));
    assert_eq!(simplified(Path::new("/home/me")), PathBuf::from("/home/me"));
}

#[cfg(windows)]
#[test]
fn windows_paths_use_the_windows_form() {
    assert_eq!(from_git("C:/Users/me/linked tree"), PathBuf::from(r"C:\Users\me\linked tree"));
    assert_eq!(simplified(Path::new(r"\\?\C:\Users\me")), PathBuf::from(r"C:\Users\me"));
    let temp = canonical(&std::env::temp_dir()).unwrap();
    assert!(!temp.to_string_lossy().contains('/'));
    assert!(temp.to_string_lossy().chars().nth(1) == Some(':'));
}
