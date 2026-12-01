# glib 0.18.5 security backport

This copy uses the glib 0.18.5 release archive from crates.io. The archive was
verified against the SHA-256 checksum in the previous Cargo.lock.

`src/variant_iter.rs` applies the two-line upstream correction for
[RUSTSEC-2024-0429 / GHSA-wrw7-89jp-8q8g](https://github.com/advisories/GHSA-wrw7-89jp-8q8g)
from [gtk-rs/gtk-rs-core b5a4071](https://github.com/gtk-rs/gtk-rs-core/commit/b5a4071).

Tauri's Linux GTK 3 stack requires glib 0.18. Cargo uses this patched source
for that dependency. Remove the patch and this directory when the dependency
chain can resolve glib 0.20 or newer. Scanners that inspect only the crate
version may still report the advisory.
