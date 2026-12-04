//! Repos inside a folder that isn't a repo itself: the app's list shows them
//! all, each file under its repo's folder (`herdr-gitview json status` on
//! such a folder, `--multi` for the ops after it).
//!
//! A repo is a folder holding `.git` (a folder, or a worktree's file). The
//! search goes [`MAX_DEPTH`] folders deep, doesn't enter a repo it found
//! (its own submodules and nested repos are git's business), skips hidden
//! folders and the ones that only hold build output ([`SKIP`]), and stops
//! at [`MAX_REPOS`]. On another machine it's one `find` there.

use std::path::{Path, PathBuf};

use anyhow::{Result, bail};

use crate::remote::{Machine, Run};

/// Folders searched below the one asked about: `a/b/c/d/.git` is found.
pub const MAX_DEPTH: usize = 4;

/// Repos found at most; the rest are left out.
pub const MAX_REPOS: usize = 100;

/// Folders never entered: dependencies and build output, big and never
/// holding the repos the person works in.
pub const SKIP: [&str; 6] = ["node_modules", "target", "vendor", "dist", "build", ".git"];

/// The repos below `dir` (not `dir` itself), as paths relative to it,
/// sorted.
pub fn find(machine: &Machine, dir: &Path) -> Result<Vec<PathBuf>> {
    let mut repos = match machine {
        Machine::Local => {
            let mut out = Vec::new();
            walk(dir, Path::new(""), 0, &mut out);
            out
        }
        Machine::On(_) => find_remote(machine, dir)?,
    };
    repos.sort();
    repos.truncate(MAX_REPOS);
    Ok(repos)
}

fn skipped(name: &str) -> bool {
    name.starts_with('.') || SKIP.contains(&name)
}

fn walk(base: &Path, rel: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth >= MAX_DEPTH || out.len() >= MAX_REPOS {
        return;
    }
    let Ok(read) = std::fs::read_dir(base.join(rel)) else {
        return;
    };
    for entry in read.flatten() {
        let name = entry.file_name();
        if skipped(&name.to_string_lossy()) || !entry.file_type().is_ok_and(|t| t.is_dir()) {
            continue;
        }
        let child = rel.join(&name);
        if base.join(&child).join(".git").exists() {
            out.push(child);
        } else {
            walk(base, &child, depth + 1, out);
        }
    }
}

fn find_remote(machine: &Machine, dir: &Path) -> Result<Vec<PathBuf>> {
    let depth = (MAX_DEPTH + 1).to_string();
    let mut argv: Vec<&str> = vec!["find", ".", "-maxdepth", &depth];
    for (i, name) in SKIP.iter().enumerate() {
        argv.extend([if i == 0 { "(" } else { "-o" }, "-name", name]);
    }
    argv.extend([")", "-prune", "-o", "-name", ".git", "-print"]);
    let cmd = machine.command(dir, &argv, Run::default());
    let out = machine.output(cmd, "a search for repos")?;
    // `find` exits 1 for a folder it couldn't read; what it found counts.
    if out.stdout.is_empty() && !out.status.success() {
        bail!(
            "{}",
            crate::remote::remote_error(&String::from_utf8_lossy(&out.stderr))
        );
    }
    let mut repos: Vec<PathBuf> = String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|l| l.strip_prefix("./")?.strip_suffix("/.git"))
        .filter(|p| !p.split('/').any(|c| c.starts_with('.')))
        .map(PathBuf::from)
        .collect();
    // Not into a repo that was found: only the outermost.
    repos.sort();
    let mut kept: Vec<PathBuf> = Vec::new();
    for repo in repos {
        if !kept.iter().any(|k| repo.starts_with(k)) {
            kept.push(repo);
        }
    }
    Ok(kept)
}

/// Which repo a path of a combined list is in: the index into `repos` and
/// the path inside that repo (`""` for the repo's own folder).
pub fn locate<'a>(repos: &[PathBuf], path: &'a str) -> Option<(usize, &'a str)> {
    let path = path
        .strip_prefix("./")
        .unwrap_or(path)
        .trim_end_matches('/');
    repos.iter().enumerate().find_map(|(i, r)| {
        let r = r.to_string_lossy();
        let rest = path.strip_prefix(r.as_ref())?;
        match rest {
            "" => Some((i, "")),
            _ => rest.strip_prefix('/').map(|inside| (i, inside)),
        }
    })
}

/// The repos a folder path of a combined list covers, when it's above
/// them (`""`/`.` is all of them).
pub fn below(repos: &[PathBuf], path: &str) -> Vec<usize> {
    let path = path
        .strip_prefix("./")
        .unwrap_or(path)
        .trim_end_matches('/');
    let path = if path == "." { "" } else { path };
    repos
        .iter()
        .enumerate()
        .filter(|(_, r)| {
            path.is_empty()
                || r.to_string_lossy()
                    .strip_prefix(path)
                    .is_some_and(|rest| rest.starts_with('/'))
        })
        .map(|(i, _)| i)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repos() -> Vec<PathBuf> {
        ["api", "apps/web", "apps/web-old"]
            .map(PathBuf::from)
            .to_vec()
    }

    #[test]
    fn a_path_is_in_the_repo_that_holds_it() {
        let r = repos();
        assert_eq!(locate(&r, "api/src/a.rs"), Some((0, "src/a.rs")));
        assert_eq!(locate(&r, "apps/web/x"), Some((1, "x")));
        assert_eq!(locate(&r, "apps/web/"), Some((1, "")));
        // Per component: `apps/web` never takes `apps/web-old/x`.
        assert_eq!(locate(&r, "apps/web-old/x"), Some((2, "x")));
        assert_eq!(locate(&r, "apps/other/x"), None);
        assert_eq!(locate(&r, "apps"), None);
    }

    #[test]
    fn a_folder_above_repos_covers_them() {
        let r = repos();
        assert_eq!(below(&r, "apps/"), [1, 2]);
        assert_eq!(below(&r, "."), [0, 1, 2]);
        assert_eq!(below(&r, "ap"), Vec::<usize>::new());
        assert_eq!(below(&r, "api/src"), Vec::<usize>::new());
    }
}
