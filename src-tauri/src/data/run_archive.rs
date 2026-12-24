//! Older AO runs, kept beside `profiles.json` instead of inside it.
//!
//! Every chat turn adds a run and none is ever removed. On 2026-12-24 one install held 5,267 of
//! them: 24 of the 24.5 MB every small change wrote, twice, to a hard disk (18 GB in six hours).
//! `profiles.json` now keeps the newest runs; the older ones are lines of an append-only file it
//! names, with how many bytes of it count. A backup of `profiles.json` therefore still names a
//! valid, shorter part of the same file. In memory nothing changes: loading puts every run back
//! in its place.
//!
//! Order of a save: append here, sync, then replace `profiles.json`. A crash in between leaves
//! bytes nothing names.

use std::{
    collections::{HashMap, HashSet},
    fs::{self, File, OpenOptions},
    hash::{Hash, Hasher},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};

use serde::{Deserialize, Serialize};

use super::model::AppData;
use crate::error::{AppError, AppResult};
use crate::integrations::ao::{Run, State};

const FILE_PREFIX: &str = "ao-runs-";
const FILE_EXTENSION: &str = "jsonl";
/// The data file as it was before its runs first moved out. Backups are pruned within the hour.
const ORIGINAL_COPY: &str = "profiles-before-ao-runs.json";
/// Runs left in `profiles.json` when older ones move out, and how many may gather before they do.
const KEPT_RUNS: usize = 40;
const MOVE_AT: usize = 80;
/// A run still working changes with every step, so it holds back the move, unless it is so old
/// that it was abandoned.
const ACTIVE_WITHIN: usize = 300;
/// Replaced lines tolerated beyond the size of the current ones before the file is written anew.
const SPARE_BYTES: u64 = 32 * 1024 * 1024;

/// Which part of which archive belongs to a `profiles.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Marker {
    file: String,
    bytes: u64,
    /// The commit line that ends those bytes, so a file rewritten to the same length is noticed.
    commit: String,
}

#[derive(Serialize)]
struct OnDisk<'a> {
    #[serde(flatten)]
    data: &'a AppData,
    #[serde(skip_serializing_if = "Option::is_none")]
    ao_runs_archive: Option<&'a Marker>,
}

#[derive(Deserialize)]
struct MarkerOnly {
    #[serde(default)]
    ao_runs_archive: Option<Marker>,
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
enum LineRef<'a> {
    Run(&'a Run),
    Commit(&'a str),
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Line {
    Run(Box<Run>),
    Commit(String),
}

/// What an archive holds, by run in order: enough to see which runs changed without keeping a
/// second copy of them all.
#[derive(Debug, Clone)]
struct Contents {
    marker: Marker,
    runs: Vec<(String, u64)>,
}

/// The archives this process last read or wrote, by data folder.
static KNOWN: Mutex<Option<HashMap<PathBuf, Contents>>> = Mutex::new(None);

fn known(dir: &Path, marker: &Marker) -> Option<Contents> {
    let slot = KNOWN
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    slot.as_ref()?
        .get(dir)
        .filter(|contents| contents.marker == *marker)
        .cloned()
}

fn remember(dir: &Path, contents: Contents) {
    KNOWN
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .get_or_insert_with(HashMap::new)
        .insert(dir.to_path_buf(), contents);
}

fn fail(message: &str) -> AppError {
    AppError::Message(format!("saved run history: {message}"))
}

fn line(value: &LineRef<'_>) -> AppResult<Vec<u8>> {
    let mut bytes = serde_json::to_vec(value)?;
    bytes.push(b'\n');
    Ok(bytes)
}

fn fingerprint(line: &[u8]) -> u64 {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    line.hash(&mut hasher);
    hasher.finish()
}

fn is_active(run: &Run) -> bool {
    !run.cancelled
        && run
            .nodes
            .iter()
            .any(|node| matches!(node.state, State::Reserved | State::Running))
}

/// How many of the oldest runs belong in the archive, `archived` of them being there already.
fn split_at(runs: &[Run], archived: usize) -> usize {
    if runs.len() < archived || runs.len() - archived <= MOVE_AT {
        return archived.min(runs.len());
    }
    let recent = runs.len().saturating_sub(ACTIVE_WITHIN);
    let active = runs[recent..]
        .iter()
        .position(is_active)
        .map_or(runs.len(), |at| recent + at);
    active.min(runs.len() - KEPT_RUNS).max(archived)
}

/// The archive file `marker` names. Its name comes from a file on disk, so only this module's own
/// names are followed.
fn archive_path(dir: &Path, marker: &Marker) -> AppResult<PathBuf> {
    let id = marker
        .file
        .strip_prefix(FILE_PREFIX)
        .and_then(|rest| rest.strip_suffix(&format!(".{FILE_EXTENSION}")))
        .unwrap_or_default();
    if id.is_empty() || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(fail("the file name is not valid"));
    }
    Ok(dir.join(&marker.file))
}

/// Whether `error` says the archive itself is gone or damaged, not that Windows, an antivirus or
/// a full handle table kept it from being read just now.
fn is_lost(error: &AppError) -> bool {
    !matches!(error, AppError::Io(error) if error.kind() != std::io::ErrorKind::NotFound)
}

fn read_bytes(path: &Path, limit: u64) -> AppResult<Vec<u8>> {
    let mut waits = [20, 60, 150, 400].iter();
    loop {
        let mut bytes = Vec::new();
        let error = match File::open(path).and_then(|file| file.take(limit).read_to_end(&mut bytes))
        {
            Ok(_) => return Ok(bytes),
            Err(error) => AppError::Io(error),
        };
        match waits.next() {
            Some(wait) if !is_lost(&error) => {
                std::thread::sleep(std::time::Duration::from_millis(*wait));
            }
            _ => return Err(error),
        }
    }
}

/// The runs in the first `marker.bytes` of its archive, and what they are.
fn read(dir: &Path, marker: &Marker) -> AppResult<(Vec<Run>, Contents)> {
    let bytes = read_bytes(&archive_path(dir, marker)?, marker.bytes)?;
    if bytes.len() as u64 != marker.bytes {
        return Err(fail("the file is shorter than expected"));
    }
    let mut runs: Vec<Run> = Vec::new();
    let mut entries: Vec<(String, u64)> = Vec::new();
    let mut places: HashMap<String, usize> = HashMap::new();
    let mut commit = None;
    for raw in bytes.split_inclusive(|byte| *byte == b'\n') {
        match serde_json::from_slice::<Line>(raw)? {
            Line::Commit(id) => commit = Some(id),
            Line::Run(run) => {
                commit = None;
                let mark = fingerprint(raw);
                // A later line replaces the run's earlier one and keeps its place.
                if let Some(at) = places.get(&run.id).copied() {
                    entries[at].1 = mark;
                    runs[at] = *run;
                } else {
                    places.insert(run.id.clone(), runs.len());
                    entries.push((run.id.clone(), mark));
                    runs.push(*run);
                }
            }
        }
    }
    if commit.as_deref() != Some(marker.commit.as_str()) {
        return Err(fail("the file does not end where expected"));
    }
    let contents = Contents {
        marker: marker.clone(),
        runs: entries,
    };
    Ok((runs, contents))
}

fn put_back(mut runs: Vec<Run>, data: &mut AppData) {
    let here: HashSet<&str> = data.ao_runs.iter().map(|run| run.id.as_str()).collect();
    runs.retain(|run| !here.contains(run.id.as_str()));
    drop(here);
    runs.append(&mut data.ao_runs);
    data.ao_runs = runs;
}

/// The newest archive in `dir`, for a `profiles.json` that names none: an older version of the
/// app saved it (it keeps only what it knows), or its archive was missing for a while.
fn unnamed_archive(dir: &Path) -> Option<Marker> {
    let mut archives: Vec<_> = fs::read_dir(dir)
        .ok()?
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let marker = Marker {
                file: entry.file_name().into_string().ok()?,
                bytes: 0,
                commit: String::new(),
            };
            archive_path(dir, &marker).ok()?;
            Some((entry.metadata().ok()?.modified().ok()?, marker))
        })
        .collect();
    archives.sort_by_key(|archive| std::cmp::Reverse(archive.0));
    archives.into_iter().find_map(|(_, marker)| {
        let bytes = read_bytes(&dir.join(&marker.file), u64::MAX).ok()?;
        // Up to the last commit line; what follows it was never finished.
        let (mut end, mut commit) = (0, None);
        let mut at = 0;
        for raw in bytes.split_inclusive(|byte| *byte == b'\n') {
            at += raw.len() as u64;
            if raw.starts_with(b"{\"commit\"") {
                if let Ok(Line::Commit(id)) = serde_json::from_slice::<Line>(raw) {
                    (end, commit) = (at, Some(id));
                }
            }
        }
        Some(Marker {
            bytes: end,
            commit: commit?,
            ..marker
        })
    })
}

/// Puts the archived runs back in front of the ones in `data`, which was parsed from `text`.
///
/// A lost archive must not cost the settings and chats that are fine, so then the newest runs
/// stay and the archive file is left as it is. One that only cannot be read just now is an error:
/// going on without it would save a list of chats with the older ones missing.
pub(super) fn restore(dir: &Path, text: &str, data: &mut AppData) -> AppResult<()> {
    let Some(marker) = serde_json::from_str::<MarkerOnly>(text)?.ao_runs_archive else {
        if let Some((runs, _)) = unnamed_archive(dir).and_then(|marker| read(dir, &marker).ok()) {
            put_back(runs, data);
        }
        return Ok(());
    };
    match read(dir, &marker) {
        Ok((runs, contents)) => {
            put_back(runs, data);
            remember(dir, contents);
        }
        Err(error) if is_lost(&error) => eprintln!(
            "Older chat history could not be read ({error}). Its file {} was left untouched",
            marker.file
        ),
        Err(error) => return Err(error),
    }
    Ok(())
}

/// One save's part of the work: the text of `profiles.json`, and what to append first.
pub(super) struct Plan {
    pub(super) text: String,
    append: Option<Append>,
}

struct Append {
    path: PathBuf,
    dir: PathBuf,
    /// Where the new lines go: the end of what the current `profiles.json` names.
    from: u64,
    lines: Vec<u8>,
    contents: Contents,
}

fn current_marker(path: &Path) -> Option<Marker> {
    let text = fs::read_to_string(path).ok()?;
    serde_json::from_str::<MarkerOnly>(&text)
        .ok()?
        .ao_runs_archive
}

/// Decides what saving `data` as `path` writes. Nothing is written here.
pub(super) fn plan(path: &Path, data: &AppData) -> AppResult<Plan> {
    let dir = path
        .parent()
        .ok_or_else(|| fail("the data folder is unknown"))?;
    let runs = &data.ao_runs;
    let distinct: HashSet<&str> = runs.iter().map(|run| run.id.as_str()).collect();
    if distinct.len() != runs.len() {
        // Lines replace each other by run id, so runs sharing one stay in the main file.
        return whole(data);
    }
    let before = match current_marker(path) {
        Some(marker) => match known(dir, &marker) {
            Some(contents) => Some(contents),
            None => match read(dir, &marker) {
                Ok((_, contents)) => Some(contents),
                Err(error) if is_lost(&error) => None,
                Err(error) => return Err(error),
            },
        },
        None => None,
    };
    // The archive continues only while its runs are still the oldest ones, in the same order.
    let before = before.filter(|contents| {
        contents.runs.len() <= runs.len()
            && contents
                .runs
                .iter()
                .zip(runs)
                .all(|((id, _), run)| *id == run.id)
    });
    let split = split_at(runs, before.as_ref().map_or(0, |known| known.runs.len()));
    if split == 0 {
        return whole(data);
    }

    let mut entries = Vec::with_capacity(split);
    let mut changed: Vec<u8> = Vec::new();
    let mut all: Vec<u8> = Vec::new();
    for (at, run) in runs[..split].iter().enumerate() {
        let bytes = line(&LineRef::Run(run))?;
        let mark = fingerprint(&bytes);
        if before
            .as_ref()
            .and_then(|known| known.runs.get(at))
            .is_none_or(|(_, old)| *old != mark)
        {
            changed.extend_from_slice(&bytes);
        }
        all.extend_from_slice(&bytes);
        entries.push((run.id.clone(), mark));
    }
    let live = all.len() as u64;
    let continued = before.filter(|known| {
        known.marker.bytes + changed.len() as u64 <= live.saturating_mul(2) + SPARE_BYTES
    });
    if let Some(known) = continued.as_ref().filter(|_| changed.is_empty()) {
        return Ok(Plan {
            text: text_of(data, split, &known.marker)?,
            append: None,
        });
    }

    let commit = uuid::Uuid::new_v4().simple().to_string();
    let (file, from, mut lines) = match continued {
        Some(known) => (known.marker.file, known.marker.bytes, changed),
        None => (
            format!(
                "{FILE_PREFIX}{}.{FILE_EXTENSION}",
                uuid::Uuid::new_v4().simple()
            ),
            0,
            all,
        ),
    };
    lines.extend(line(&LineRef::Commit(&commit))?);
    let marker = Marker {
        file,
        bytes: from + lines.len() as u64,
        commit,
    };
    Ok(Plan {
        text: text_of(data, split, &marker)?,
        append: Some(Append {
            path: archive_path(dir, &marker)?,
            dir: dir.to_path_buf(),
            from,
            lines,
            contents: Contents {
                marker,
                runs: entries,
            },
        }),
    })
}

fn whole(data: &AppData) -> AppResult<Plan> {
    Ok(Plan {
        text: serde_json::to_string_pretty(data)?,
        append: None,
    })
}

/// `data` as `profiles.json` holds it, its first `split` runs left to the archive.
fn text_of(data: &AppData, split: usize, marker: &Marker) -> AppResult<String> {
    // Named one by one, so a field added to AppData cannot be forgotten here.
    let AppData {
        ao_runs,
        ao_task_lifecycle,
        ao_teams,
        ao_limits,
        execution_book,
        control_board,
        provider_registry_revision,
        provider_profiles,
        orchestrator_registry_revision,
        orchestrator_profiles,
        integration_leases,
        sandbox_permissions,
        computer_permissions,
        frp_profiles,
        last_workspace_id,
        download,
        proxy,
        shared_secrets,
        workspace_secrets,
        app_secrets,
        oauth_refresh_tokens,
        profiles,
    } = data;
    let main = AppData {
        ao_runs: ao_runs[split..].to_vec(),
        ao_task_lifecycle: ao_task_lifecycle.clone(),
        ao_teams: ao_teams.clone(),
        ao_limits: ao_limits.clone(),
        execution_book: execution_book.clone(),
        control_board: control_board.clone(),
        provider_registry_revision: *provider_registry_revision,
        provider_profiles: provider_profiles.clone(),
        orchestrator_registry_revision: *orchestrator_registry_revision,
        orchestrator_profiles: orchestrator_profiles.clone(),
        integration_leases: integration_leases.clone(),
        sandbox_permissions: sandbox_permissions.clone(),
        computer_permissions: computer_permissions.clone(),
        frp_profiles: frp_profiles.clone(),
        last_workspace_id: last_workspace_id.clone(),
        download: download.clone(),
        proxy: proxy.clone(),
        shared_secrets: shared_secrets.clone(),
        workspace_secrets: workspace_secrets.clone(),
        app_secrets: app_secrets.clone(),
        oauth_refresh_tokens: oauth_refresh_tokens.clone(),
        profiles: profiles.clone(),
    };
    Ok(serde_json::to_string_pretty(&OnDisk {
        data: &main,
        ao_runs_archive: Some(marker),
    })?)
}

impl Plan {
    /// Keeps one copy of the data file at `path` from before any run moves out of it.
    pub(super) fn keep_original(&self, path: &Path, trash: &Path) -> AppResult<()> {
        let kept = trash.join(ORIGINAL_COPY);
        let first = self.append.as_ref().is_some_and(|append| append.from == 0);
        if !first || !path.exists() || kept.exists() {
            return Ok(());
        }
        fs::create_dir_all(trash)?;
        // Renamed when complete, so a copy that was cut short is never taken for the real one.
        let partial = trash.join(format!("{ORIGINAL_COPY}.partial"));
        fs::copy(path, &partial)?;
        fs::rename(&partial, &kept)?;
        Ok(())
    }

    /// Appends and syncs the runs that move out, before `profiles.json` names them.
    pub(super) fn write_runs(&self, trash: &Path) -> AppResult<()> {
        let Some(append) = &self.append else {
            return Ok(());
        };
        let mut options = OpenOptions::new();
        options.read(true).write(true);
        if append.from == 0 {
            options.create_new(true);
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&append.path)?;
        let length = file.metadata()?.len();
        if length < append.from {
            return Err(fail("the file is shorter than expected"));
        }
        if length > append.from {
            // Left by a crash, or by a newer profiles.json that a backup has replaced since.
            // Those lines may be the only copy, so they are kept.
            keep_unnamed(&mut file, append.from, trash)?;
            file.set_len(append.from)?;
        }
        file.seek(SeekFrom::Start(append.from))?;
        let written = file
            .write_all(&append.lines)
            .and_then(|()| file.sync_all())
            .map_err(AppError::from);
        if written.is_err() {
            drop(file);
            self.undo_runs();
        }
        written
    }

    /// Takes back write_runs after `profiles.json` could not be replaced; best effort, since bytes
    /// nothing names are harmless.
    pub(super) fn undo_runs(&self) {
        let Some(append) = &self.append else {
            return;
        };
        if append.from == 0 {
            let _ = fs::remove_file(&append.path);
        } else if let Ok(file) = OpenOptions::new().write(true).open(&append.path) {
            let _ = file.set_len(append.from);
        }
    }

    /// `profiles.json` now names what write_runs appended.
    pub(super) fn committed(self) {
        if let Some(append) = self.append {
            remember(&append.dir, append.contents);
        }
    }
}

fn keep_unnamed(file: &mut File, from: u64, trash: &Path) -> AppResult<()> {
    fs::create_dir_all(trash)?;
    let kept = trash.join(format!(
        "{FILE_PREFIX}unnamed-{}.{FILE_EXTENSION}",
        uuid::Uuid::new_v4().simple()
    ));
    file.seek(SeekFrom::Start(from))?;
    let mut copy = OpenOptions::new().write(true).create_new(true).open(kept)?;
    std::io::copy(file, &mut copy)?;
    copy.sync_all()?;
    Ok(())
}

#[cfg(test)]
pub(super) mod tests {
    use super::super::migrate::{read_valid_data, write_data_at};
    use super::*;

    pub(in crate::data) fn run(number: usize) -> Run {
        serde_json::from_value(serde_json::json!({
            "id": format!("run-{number}"), "workspace_id": "ws", "project_id": "task",
            "revision": 0,
            "nodes": [{"id":"planner","task_id":"task","role":"planner","parents":[],"x":0,"y":0,
                "state":"finished","route":{"harness_id":"codex-native","provider_id":"chatgpt-web",
                "account_id":"chatgpt-web","model":"chatgpt-web/pro",
                "permission_profile":":read-only"}}]
        }))
        .unwrap()
    }

    struct Fixture {
        root: tempfile::TempDir,
        path: PathBuf,
        data: AppData,
    }

    impl Fixture {
        fn new(runs: usize) -> Self {
            let root = tempfile::tempdir().unwrap();
            let path = root.path().join("data/profiles.json");
            let data = AppData {
                ao_runs: (0..runs).map(run).collect(),
                last_workspace_id: "ws".into(),
                ..Default::default()
            };
            let fixture = Self { root, path, data };
            fixture.save();
            fixture
        }
        fn save(&self) {
            write_data_at(&self.path, self.root.path(), &self.data).unwrap();
        }
        fn read(&self) -> AppData {
            // As another process would: nothing remembered.
            KNOWN
                .lock()
                .unwrap()
                .get_or_insert_with(HashMap::new)
                .remove(self.dir());
            read_valid_data(&self.path, &self.path).unwrap()
        }
        fn dir(&self) -> &Path {
            self.path.parent().unwrap()
        }
        fn marker(&self) -> Option<Marker> {
            current_marker(&self.path)
        }
        fn archives(&self) -> Vec<PathBuf> {
            fs::read_dir(self.dir())
                .unwrap()
                .map(|entry| entry.unwrap().path())
                .filter(|path| path.extension().is_some_and(|kind| kind == FILE_EXTENSION))
                .collect()
        }
        fn in_main_file(&self) -> usize {
            let text = fs::read_to_string(&self.path).unwrap();
            serde_json::from_str::<AppData>(&text)
                .unwrap()
                .ao_runs
                .len()
        }
    }

    #[test]
    fn older_runs_move_out_once_and_every_run_comes_back_in_order() {
        let mut fixture = Fixture::new(MOVE_AT);
        assert!(
            fixture.archives().is_empty(),
            "a short history stays in one file"
        );
        fixture.data.ao_runs = (0..500).map(run).collect();
        fixture.save();
        assert_eq!(fixture.in_main_file(), KEPT_RUNS);
        assert_eq!(fixture.read().ao_runs, fixture.data.ao_runs);

        // A small change writes the small file only.
        let marker = fixture.marker();
        fixture.data.last_workspace_id = "other".into();
        fixture.data.ao_runs.push(run(500));
        fixture.save();
        assert_eq!(fixture.marker(), marker);
        assert_eq!(fixture.in_main_file(), KEPT_RUNS + 1);
        assert_eq!(fixture.read().ao_runs, fixture.data.ao_runs);
        assert_eq!(fixture.read().last_workspace_id, "other");
    }

    #[test]
    fn the_file_from_before_the_first_move_is_kept_once() {
        let mut fixture = Fixture::new(10);
        let kept = fixture
            .root
            .path()
            .join("Trash/data-corruption")
            .join(ORIGINAL_COPY);
        assert!(!kept.exists(), "nothing has moved yet");
        let original = fs::read(&fixture.path).unwrap();
        for number in 10..MOVE_AT * 3 {
            fixture.data.ao_runs.push(run(number));
        }
        fixture.save();
        assert!(fixture.marker().is_some());
        assert_eq!(fs::read(&kept).unwrap(), original);
        // A new archive later (its file was lost) does not replace it.
        fs::remove_file(&fixture.archives()[0]).unwrap();
        fixture.data = fixture.read();
        for number in 1000..1000 + MOVE_AT * 2 {
            fixture.data.ao_runs.push(run(number));
        }
        fixture.save();
        assert_eq!(fs::read(&kept).unwrap(), original);
    }

    #[test]
    fn a_changed_older_run_adds_one_line_and_earlier_backups_still_read() {
        let mut fixture = Fixture::new(500);
        let backup = fixture.root.path().join("backup.json");
        fs::copy(&fixture.path, &backup).unwrap();
        let before = fixture.marker().unwrap();
        fixture.data.ao_runs[7].revision = 3;
        fixture.save();
        let after = fixture.marker().unwrap();
        assert_eq!(after.file, before.file);
        assert!(after.bytes - before.bytes < 2_000, "one run and its commit");
        assert_eq!(fixture.read().ao_runs, fixture.data.ao_runs);
        let restored = read_valid_data(&backup, &fixture.path).unwrap();
        assert_eq!(restored.ao_runs.len(), 500);
        assert_eq!(restored.ao_runs[7].revision, 0);
    }

    #[test]
    fn a_running_mission_stays_in_the_main_file_unless_it_was_abandoned() {
        let mut runs: Vec<Run> = (0..500).map(run).collect();
        runs[10].nodes[0].state = State::Running;
        assert_eq!(split_at(&runs, 0), 460);
        runs[400].nodes[0].state = State::Reserved;
        assert_eq!(split_at(&runs, 0), 400);
        assert_eq!(split_at(&runs, 430), 430, "archived runs never move back");
        runs[400].cancelled = true;
        assert_eq!(split_at(&runs, 0), 460);
        assert_eq!(split_at(&runs, 430), 430);
    }

    #[test]
    fn a_lost_archive_costs_no_settings_and_its_runs_return_with_it() {
        let mut fixture = Fixture::new(500);
        let archive = fixture.archives().remove(0);
        let aside = fixture.root.path().join("aside");
        fs::rename(&archive, &aside).unwrap();
        let mut data = fixture.read();
        assert_eq!(data.ao_runs.len(), KEPT_RUNS);
        assert_eq!(data.last_workspace_id, "ws");
        data.last_workspace_id = "changed meanwhile".into();
        write_data_at(&fixture.path, fixture.root.path(), &data).unwrap();
        fs::rename(&aside, &archive).unwrap();
        let healed = fixture.read();
        assert_eq!(healed.ao_runs, fixture.data.ao_runs);
        assert_eq!(healed.last_workspace_id, "changed meanwhile");
        fixture.data = healed;
        fixture.save();
        assert_eq!(fixture.read().ao_runs.len(), 500);
    }

    #[cfg(windows)]
    #[test]
    fn an_archive_locked_for_now_fails_the_read_instead_of_dropping_runs() {
        use std::os::windows::fs::OpenOptionsExt;
        let mut fixture = Fixture::new(500);
        let archive = fixture.archives().remove(0);
        let lock = OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&archive)
            .unwrap();
        KNOWN
            .lock()
            .unwrap()
            .as_mut()
            .unwrap()
            .remove(fixture.dir());
        assert!(read_valid_data(&fixture.path, &fixture.path).is_err());
        fixture.data.last_workspace_id = "x".into();
        assert!(plan(&fixture.path, &fixture.data).is_err());
        drop(lock);
        assert_eq!(fixture.read().ao_runs.len(), 500);
    }

    #[test]
    fn a_file_saved_by_an_older_version_gets_its_runs_back() {
        let mut fixture = Fixture::new(500);
        // An older version keeps the runs it sees, adds one and drops the field it doesn't know.
        let text = fs::read_to_string(&fixture.path).unwrap();
        let mut old: AppData = serde_json::from_str(&text).unwrap();
        old.ao_runs.push(run(500));
        fs::write(&fixture.path, serde_json::to_string_pretty(&old).unwrap()).unwrap();
        fixture.data.ao_runs.push(run(500));
        assert_eq!(fixture.read().ao_runs, fixture.data.ao_runs);
    }

    #[test]
    fn lines_a_crash_left_are_set_aside_before_the_next_append() {
        let mut fixture = Fixture::new(500);
        let archive = fixture.archives().remove(0);
        let mut file = OpenOptions::new().append(true).open(&archive).unwrap();
        file.write_all(b"half a li").unwrap();
        drop(file);
        fixture.data.ao_runs[1].revision = 1;
        fixture.save();
        assert_eq!(fixture.read().ao_runs, fixture.data.ao_runs);
        let aside = fixture.root.path().join("Trash/data-corruption");
        let kept = fs::read_dir(aside).unwrap().next().unwrap().unwrap();
        assert_eq!(fs::read(kept.path()).unwrap(), b"half a li");
    }

    #[test]
    fn a_marker_never_leads_outside_the_data_folder() {
        for file in [
            "../ao-runs-ab.jsonl",
            "ao-runs-../x.jsonl",
            "ao-runs-.jsonl",
            "C:/a.jsonl",
        ] {
            let marker = Marker {
                file: file.into(),
                bytes: 1,
                commit: String::new(),
            };
            assert!(archive_path(Path::new("data"), &marker).is_err(), "{file}");
        }
    }
}
