//! One connection to the website: registration, the sync of each character, and the removals.
//! Follows "One upload, start to end" in docs/API.md.

use super::api::{Client, Hit, Reply};
use super::config::{self, UploadConfig};
use super::counts;
use super::keys::{self, KeyStore};
use super::state::{self, CharState, LogEntry, UploadState, now};
use super::{Error, Result};
use crate::renames::Book;
use scarlet_part::build::{Built, Options, Stats, build_parts};
use scarlet_part::payload::{Ev, parse_scl};
use scarlet_part::pseudo::hex;
use scarlet_part::wire;
use scarlet_part::{fishing, imports};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Instant;

const MANIFEST_TYPE: &str = "application/vnd.scarlet.manifest+zstd";
const PARTS_TYPE: &str = "application/vnd.scarlet.parts+zstd";

/// What one character's sync did. No part text, nothing but counts.
#[derive(Clone, Debug, Default)]
pub struct CharReport {
    pub name: String,
    /// Parts the app holds for the character in the groups that are on.
    pub parts: usize,
    /// True when the one compare request was all it took.
    pub matched: bool,
    pub parts_sent: usize,
    pub sessions_sent: usize,
    pub requests: usize,
    pub sent: u64,
    pub received: u64,
    pub ms: u64,
    /// Groups the server refused; they are off now and the caller keeps them off.
    pub refused: Vec<String>,
    /// Why nothing was done or what went wrong.
    pub note: Option<String>,
    pub failed: bool,
    /// The failure may pass: no answer, a 5xx or a 429. A refusal or a local fault will not.
    pub retry: bool,
}

#[derive(Clone, Debug)]
pub struct LinkInfo {
    pub code: String,
    pub url: String,
    pub expires_at: String,
}

#[derive(Clone, Debug)]
pub struct Me {
    pub linked: bool,
    pub relink: bool,
    pub characters: u64,
}

impl Me {
    /// True while the website would link this install to the account that confirms its code: not linked yet, or
    /// linked to an account that can no longer sign in (scarlet-web's `docs/API.md`, `GET /installs/me`, `relink`).
    pub fn offers_link(&self) -> bool {
        !self.linked || self.relink
    }
}

/// The answer to a request that may be answered "not changed".
pub enum Fetched {
    Unchanged,
    Fresh(Value, Option<String>),
}

pub struct Session {
    pub cfg: UploadConfig,
    out: PathBuf,
    client: Client,
    state: UploadState,
    groups_server_lacks: BTreeSet<String>,
}

/// Character folders under the data folder: those with a `payloads` folder.
pub fn list_characters(out: &Path) -> Vec<String> {
    let mut v: Vec<String> = std::fs::read_dir(out)
        .into_iter()
        .flatten()
        .filter_map(|e| e.ok())
        .filter(|e| e.path().join("payloads").is_dir())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    v.sort();
    v
}

impl Session {
    /// Connect with this PC's install identity. With `create` unset and no identity yet, there
    /// is nothing on the server to speak of and `None` comes back.
    pub fn open(
        cfg: &UploadConfig,
        out: &Path,
        store: &dyn KeyStore,
        create: bool,
    ) -> Result<Option<Session>> {
        if let Some(p) = cfg.server_problem() {
            return Err(Error::local(p));
        }
        let Some((id, fresh)) = keys::identity(store, create)? else {
            return Ok(None);
        };
        let mut state = state::load(out);
        if fresh {
            // Install ids remembered for an earlier key do not belong to this one.
            state.installs.clear();
        }
        let mut s = Session {
            cfg: cfg.clone(),
            out: out.to_path_buf(),
            client: Client::new(&cfg.server, Some(&id.seed)),
            state,
            groups_server_lacks: BTreeSet::new(),
        };
        s.cfg.follow_renames(&Book::load(out).renamed);
        s.ensure_registered(false)?;
        Ok(Some(s))
    }

    fn site(&self) -> String {
        self.client.site().to_string()
    }

    fn ensure_registered(&mut self, force: bool) -> Result<()> {
        let site = self.site();
        if !force && let Some(id) = self.state.installs.get(&site) {
            let id = id.clone();
            self.client.set_install(&id);
            return Ok(());
        }
        let reply = self.client.register("Scarlet app")?;
        let id = reply
            .json
            .pointer("/install/id")
            .and_then(Value::as_str)
            .ok_or_else(|| Error::local("the server did not answer with an install id"))?
            .to_string();
        self.client.set_install(&id);
        self.state.installs.insert(site, id);
        state::save(&self.out, &self.state)
    }

    /// A signed request; an install the server does not know (its database was reset) is
    /// registered again once, which is a new request and not a retry of the refused one.
    fn api(
        &mut self,
        method: &'static str,
        path: &str,
        body: Option<(&str, &[u8])>,
    ) -> Result<Reply> {
        let first = self.call(method, path, body);
        if matches!(&first, Err(e) if e.code() == Some("unknown_install")) {
            self.ensure_registered(true)?;
            return self.call(method, path, body);
        }
        first
    }

    fn call(
        &mut self,
        method: &'static str,
        path: &str,
        body: Option<(&str, &[u8])>,
    ) -> Result<Reply> {
        match body {
            Some((ct, b)) => self.client.call_body(method, path, ct, b),
            None => self.client.call(method, path),
        }
    }

    /// Requests made so far, oldest first.
    pub fn hits(&self) -> &[Hit] {
        &self.client.hits
    }

    pub fn state(&self) -> &UploadState {
        &self.state
    }

    fn build_by_name(&self, name: &str) -> Result<Built> {
        let dir = self.out.join(name);
        let mut main =
            load_payloads_by_header(&dir.join("payloads"), "scarlet").map_err(Error::local)?;
        if main.is_empty() {
            return Err(Error::local(format!(
                "{}: no readable payload",
                dir.join("payloads").display()
            )));
        }
        let addon_dir = dir.join("addons").join("payloads");
        let mut addon = if addon_dir.is_dir() {
            load_payloads_by_header(&addon_dir, "scarletaddons").map_err(Error::local)?
        } else {
            Vec::new()
        };
        for (header, _) in &addon {
            if !main.iter().any(|(h, _)| h == header) {
                main.push((header.clone(), Vec::new()));
            }
        }
        let opts = Options {
            on: self
                .cfg
                .on_groups()
                .difference(&self.groups_server_lacks)
                .cloned()
                .collect(),
        };
        let mut built = Built {
            parts: Vec::new(),
            stats: Stats::default(),
        };
        let creatures = crate::wdb::load_cache(&self.out);
        let cached = crate::clientcache::load(&self.out);
        for (header, mut events) in main {
            super::cache_lines::inject(&mut events, &cached, &creatures, &opts);
            let at = addon.iter().position(|(h, _)| *h == header);
            let lines = at.map_or_else(Vec::new, |i| std::mem::take(&mut addon[i].1));
            built
                .parts
                .extend(build_parts(&header, events, lines, &opts).parts);
        }
        for (header, events) in
            load_by_header(&dir.join("imports").join("payloads"), "scarletimports")
        {
            built
                .parts
                .extend(imports::build_parts(&header, events, &opts));
        }
        for (header, events) in
            load_by_header(&dir.join("fishing").join("payloads"), "scarletfishing")
        {
            built
                .parts
                .extend(fishing::build_parts(&header, events, &opts));
        }
        for (header, events) in counts::load(&dir) {
            built
                .parts
                .extend(counts::build_parts(&header, events, &opts));
        }
        Ok(built)
    }

    /// Sync every character with uploading on, or only `only`.
    pub fn sync_all(&mut self, only: Option<&str>) -> Vec<CharReport> {
        let mut reports = Vec::new();
        for name in list_characters(&self.out) {
            if only.is_some_and(|o| o != name) {
                continue;
            }
            let _exclusive = crate::export::hold_exports();
            if !self.out.join(&name).join("payloads").is_dir() {
                continue;
            }
            self.state.characters = state::load(&self.out).characters;
            self.cfg.follow_renames(&Book::load(&self.out).renamed);
            if !self.cfg.character_on(&name) {
                continue;
            }
            let start = self.client.hits.len();
            let t = Instant::now();
            let mut r = CharReport {
                name: name.clone(),
                ..CharReport::default()
            };
            if let Err(e) = self.sync_character(&name, &mut r) {
                r.failed = true;
                r.retry = e.transient();
                r.note = Some(e.to_string());
            }
            r.ms = t.elapsed().as_millis() as u64;
            let hits = &self.client.hits[start..];
            r.requests = hits.len();
            r.sent = hits.iter().map(Hit::sent).sum();
            r.received = hits.iter().map(Hit::received).sum();
            if r.sent > 0 {
                let st = self.state.characters.entry(r.name.clone()).or_default();
                st.last_sent = r.sent;
                st.last_received = r.received;
                st.total_sent += r.sent;
                st.total_received += r.received;
                let _ = state::save(&self.out, &self.state);
            }
            reports.push(r);
        }
        let _exclusive = crate::export::hold_exports();
        self.state.characters = state::load(&self.out).characters;
        let sent: Vec<&CharReport> = reports.iter().filter(|r| r.parts_sent > 0).collect();
        self.state.log(LogEntry {
            at: now(),
            parts: sent.iter().map(|r| r.parts_sent as u64).sum(),
            sessions: sent.iter().map(|r| r.sessions_sent as u64).sum(),
            sent: reports.iter().map(|r| r.sent).sum(),
            characters: sent.iter().map(|r| r.name.clone()).collect(),
            error: reports
                .iter()
                .find(|r| r.failed)
                .and_then(|r| r.note.clone()),
            repeats: 0,
        });
        let _ = state::save(&self.out, &self.state);
        reports
    }

    fn sync_character(&mut self, name: &str, report: &mut CharReport) -> Result<()> {
        for _ in 0..=config::all_groups().len() {
            let built = self.build_by_name(name)?;
            let character = name.to_string();
            report.name = character.clone();
            report.parts = built.parts.len();
            let held = self
                .state
                .characters
                .get(&character)
                .is_some_and(|s| !s.acked.is_empty());
            if built.parts.is_empty() && !held {
                report.matched = true;
                report.note = Some("no finished session yet".into());
                return Ok(());
            }
            match self.run(&character, &built, report) {
                Err(Error::Api { code, extra, .. }) if code == "group_refused" => {
                    let groups: Vec<String> = extra
                        .get("groups")
                        .and_then(Value::as_array)
                        .map(|a| {
                            a.iter()
                                .filter_map(|g| g.as_str().map(String::from))
                                .collect()
                        })
                        .unwrap_or_default();
                    if groups.is_empty() {
                        return Err(Error::local("the server refused a group it did not name"));
                    }
                    for g in groups {
                        self.cfg.groups.insert(g.clone(), false);
                        report.refused.push(g);
                    }
                }
                Err(Error::Api { code, extra, .. }) if code == "unknown_group" => {
                    let Some(g) = extra.get("group").and_then(Value::as_str) else {
                        return Err(Error::local(
                            "the server does not know a group it did not name",
                        ));
                    };
                    if !self.groups_server_lacks.insert(g.to_string()) {
                        return Err(Error::local(format!(
                            "the server does not know the {g} group"
                        )));
                    }
                    report.note = Some(format!(
                        "the server does not have the {g} group yet; it was left out"
                    ));
                }
                other => return other,
            }
        }
        Err(Error::local("the server kept refusing groups"))
    }

    fn run(&mut self, character: &str, built: &Built, report: &mut CharReport) -> Result<()> {
        let groups: Vec<String> = self
            .cfg
            .api_groups()
            .into_iter()
            .filter(|g| !self.groups_server_lacks.contains(g))
            .collect();
        let guid = Book::load(&self.out).guid_of(character).map(str::to_string);
        let told = guid.as_deref().is_none_or(|g| {
            self.state
                .characters
                .get(character)
                .is_some_and(|s| s.guid == g)
        });
        let ids: Vec<String> = built.parts.iter().map(|p| hex(&p.id)).collect();
        let digest = hex(&wire::set_digest(built.parts.iter().map(|p| &p.id)));
        let sync = json!({
            "character": character,
            "groups": groups,
            "count": built.parts.len(),
            "digest": digest,
        })
        .to_string();
        let reply = self.api(
            "POST",
            "/upload/sync",
            Some(("application/json", sync.as_bytes())),
        )?;
        if told && reply.json.get("match").and_then(Value::as_bool) == Some(true) {
            report.matched = true;
            return self.finish(character, built, &ids, guid);
        }

        let entries: Vec<Value> = built
            .parts
            .iter()
            .zip(&ids)
            .map(|(p, id)| {
                json!({"id": id, "session": p.session, "group": p.group, "lines": p.lines, "raw_bytes": p.text.len()})
            })
            .collect();
        let mut manifest = json!({"character": character, "groups": groups, "parts": entries});
        if let Some(g) = &guid {
            manifest["guid"] = json!(g);
        }
        let manifest = manifest.to_string();
        let frame = zstd_frame(manifest.as_bytes())?;
        let reply = self.api("POST", "/upload/manifest", Some((MANIFEST_TYPE, &frame)))?;
        let need: Vec<&str> = reply
            .json
            .get("need")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_str).collect())
            .unwrap_or_default();

        let at: HashMap<&str, usize> = ids
            .iter()
            .enumerate()
            .map(|(i, id)| (id.as_str(), i))
            .collect();
        let mut picked: Vec<usize> = Vec::new();
        for id in &need {
            picked.push(*at.get(id).ok_or_else(|| {
                Error::local("the server asked for a part this PC does not hold")
            })?);
        }
        let texts: Vec<&str> = picked
            .iter()
            .map(|&i| built.parts[i].text.as_str())
            .collect();
        let sessions: BTreeSet<i64> = picked.iter().map(|&i| built.parts[i].session).collect();
        for (body, idx) in wire::split_requests(&texts).map_err(Error::local)? {
            let reply = self.api("POST", "/upload/parts", Some((PARTS_TYPE, &body)))?;
            let stored = reply
                .json
                .get("stored")
                .and_then(Value::as_array)
                .map_or(0, Vec::len);
            if stored != idx.len() {
                return Err(Error::local("the server stored fewer parts than were sent"));
            }
            report.parts_sent += idx.len();
        }
        report.sessions_sent = sessions.len();
        self.finish(character, built, &ids, guid)
    }

    /// The server now holds exactly these parts: remember them.
    fn finish(
        &mut self,
        character: &str,
        built: &Built,
        ids: &[String],
        guid: Option<String>,
    ) -> Result<()> {
        let mut acked = ids.to_vec();
        acked.sort();
        let sessions = built
            .parts
            .iter()
            .map(|p| p.session)
            .collect::<BTreeSet<_>>()
            .len() as u64;
        let st: &mut CharState = self
            .state
            .characters
            .entry(character.to_string())
            .or_default();
        st.acked = acked;
        st.guid = guid.unwrap_or_default();
        st.last_sync = now();
        st.sessions = sessions;
        state::save(&self.out, &self.state)
    }

    /// `DELETE /upload/groups/{key}`: the server drops that group and refuses it until it is
    /// accepted again. Returns the answer's `parts_removed` and `rows_removed`.
    pub fn remove_group(&mut self, key: &str) -> Result<(u64, u64)> {
        check_group(key)?;
        let r = self.api("DELETE", &format!("/upload/groups/{key}"), None)?;
        for st in self.state.characters.values_mut() {
            st.acked.clear();
        }
        state::save(&self.out, &self.state)?;
        let n = |k: &str| r.json.get(k).and_then(Value::as_u64).unwrap_or(0);
        Ok((n("parts_removed"), n("rows_removed")))
    }

    /// `PUT /upload/groups/{key}`: the server accepts the group again.
    pub fn restore_group(&mut self, key: &str) -> Result<()> {
        check_group(key)?;
        self.api("PUT", &format!("/upload/groups/{key}"), None)?;
        Ok(())
    }

    /// `DELETE /installs/me/link`: this install leaves its account. Uploaded data stays on the
    /// account. Returns whether the server unlinked it.
    pub fn unlink_account(&mut self) -> Result<bool> {
        let r = self.api("DELETE", "/installs/me/link", None)?;
        let unlinked = r
            .json
            .get("unlinked")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if unlinked {
            self.state.characters.clear();
            state::save(&self.out, &self.state)?;
        }
        Ok(unlinked)
    }

    /// `DELETE /upload/characters/{name}`: the server drops that character's uploads. Returns
    /// whether it held the character, and the answer's `parts_removed` and `rows_removed`.
    pub fn remove_character(&mut self, character: &str) -> Result<(bool, u64, u64)> {
        let r = self.api(
            "DELETE",
            &format!("/upload/characters/{}", percent_encode(character)),
            None,
        )?;
        self.state.characters.remove(character);
        state::save(&self.out, &self.state)?;
        let n = |k: &str| r.json.get(k).and_then(Value::as_u64).unwrap_or(0);
        let removed = r
            .json
            .get("removed")
            .and_then(Value::as_bool)
            .unwrap_or_else(|| n("parts_removed") + n("rows_removed") > 0);
        Ok((removed, n("parts_removed"), n("rows_removed")))
    }

    /// `DELETE /upload`: everything this install's owner uploaded. Returns the answer's counts.
    pub fn delete_all(&mut self) -> Result<(u64, u64, u64)> {
        let r = self.api("DELETE", "/upload", None)?;
        self.state.characters.clear();
        state::save(&self.out, &self.state)?;
        let n = |k: &str| r.json.get(k).and_then(Value::as_u64).unwrap_or(0);
        Ok((
            n("characters_removed"),
            n("parts_removed"),
            n("rows_removed"),
        ))
    }

    /// A link code, and the page to confirm it on. The address carries a redeem signature the
    /// website checks against the install's public key, so only this PC can complete the link; the
    /// code is not in it, the person types the one shown here. The signed text is built here from
    /// a well-formed code, never taken from the server, so a server cannot have the key sign
    /// anything else.
    pub fn link(&mut self) -> Result<LinkInfo> {
        const REDEEM_LINE: &str = "scarlet-link-redeem";
        let r = self.api("POST", "/installs/link-code", None)?;
        let text = |k: &str| {
            r.json
                .get(k)
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string()
        };
        let code = text("code");
        if !is_link_code(&code) {
            return Err(Error::local(
                "the server sent a link code the app does not accept",
            ));
        }
        let redeem = self.client.sign(&format!("{REDEEM_LINE}\n{code}"))?;
        Ok(LinkInfo {
            url: format!("{}/link?redeem={}", self.site(), query_escape(&redeem)),
            code,
            expires_at: text("expires_at"),
        })
    }

    pub fn me(&mut self) -> Result<Me> {
        let r = self.api("GET", "/installs/me", None)?;
        Ok(Me {
            linked: r
                .json
                .get("linked")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            relink: r
                .json
                .get("relink")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            characters: r
                .json
                .get("characters")
                .and_then(Value::as_u64)
                .unwrap_or(0),
        })
    }

    /// `GET /installs/me/feats`, as the server answered.
    pub fn feats(&mut self) -> Result<Value> {
        Ok(self.api("GET", "/installs/me/feats", None)?.json)
    }

    /// `GET /installs/me/market`, with `If-None-Match` when `etag` is given: the market's prices and recipes, or
    /// `Fetched::Unchanged` when the server answered 304.
    pub fn market(&mut self, etag: Option<&str>) -> Result<Fetched> {
        self.if_changed("/installs/me/market", etag)
    }

    /// `GET /installs/me/armory`, with `If-None-Match` when `etag` is given: what the site holds of this install's
    /// characters from Battle.net, or `Fetched::Unchanged` when the server answered 304.
    pub fn armory(&mut self, etag: Option<&str>) -> Result<Fetched> {
        self.if_changed("/installs/me/armory", etag)
    }

    /// A render the armory answer names, by its site path: the bytes and their `Content-Type`.
    pub fn render(&mut self, path: &str, max: u64) -> Result<(Vec<u8>, String)> {
        self.client.fetch_file(path, max)
    }

    fn if_changed(&mut self, path: &str, etag: Option<&str>) -> Result<Fetched> {
        let first = self.client.call_if_changed(path, etag);
        let reply = if matches!(&first, Err(e) if e.code() == Some("unknown_install")) {
            self.ensure_registered(true)?;
            self.client.call_if_changed(path, etag)?
        } else {
            first?
        };
        Ok(if reply.status == 304 {
            Fetched::Unchanged
        } else {
            Fetched::Fresh(reply.json, reply.etag)
        })
    }

    /// `GET /installs/me/world?levels=...`, as the server answered: the deaths of players in each level bracket
    /// (a level rounded down to a ten), at most seven brackets.
    pub fn world(&mut self, levels: &[i64]) -> Result<Value> {
        let list: Vec<String> = levels.iter().map(i64::to_string).collect();
        Ok(self
            .api(
                "GET",
                &format!("/installs/me/world?levels={}", list.join(",")),
                None,
            )?
            .json)
    }

    /// `GET /installs/me/class-page/{character}`, as the server answered: the class page of one
    /// character of this install, or an empty list when the site has none for it.
    pub fn class_page(&mut self, character: &str) -> Result<Value> {
        let name = percent_encode(character);
        Ok(self
            .api("GET", &format!("/installs/me/class-page/{name}"), None)?
            .json)
    }

    /// `GET /installs/me/levelling/{character}`, as the server answered: the leveling figures of one
    /// character of this install, or `{"character": null}` when the site has none for it.
    pub fn levelling(&mut self, character: &str) -> Result<Value> {
        let name = percent_encode(character);
        Ok(self
            .api("GET", &format!("/installs/me/levelling/{name}"), None)?
            .json)
    }

    /// `GET /installs/me/item-values?ids=...`, as the server answered: today's value of each item
    /// it has one for, with the scan time and who the prices are credited to. At most 500 ids.
    pub fn item_values(&mut self, ids: &[i64]) -> Result<Value> {
        let list: Vec<String> = ids.iter().map(i64::to_string).collect();
        Ok(self
            .api(
                "GET",
                &format!("/installs/me/item-values?ids={}", list.join(",")),
                None,
            )?
            .json)
    }

    /// `GET /installs/me/item-values/{item}/days`, as the server answered: the item's value on
    /// each of the last 30 days.
    pub fn item_value_days(&mut self, item: i64) -> Result<Value> {
        Ok(self
            .api(
                "GET",
                &format!("/installs/me/item-values/{item}/days"),
                None,
            )?
            .json)
    }

    /// `GET /installs/me/item-values/days?ids=...&from=...`, as the server answered: each item's
    /// value on every UTC day from `from` (`YYYY-MM-DD`) to yesterday, with the first day a market
    /// priced it. At most 200 ids.
    pub fn item_value_days_from(&mut self, ids: &[i64], from: &str) -> Result<Value> {
        let list: Vec<String> = ids.iter().map(i64::to_string).collect();
        Ok(self
            .api(
                "GET",
                &format!(
                    "/installs/me/item-values/days?ids={}&from={from}",
                    list.join(",")
                ),
                None,
            )?
            .json)
    }

    /// `POST /installs/me/feats/seen`: the tier shown for each feat key of one character.
    pub fn feats_seen(&mut self, character: &str, shown: &BTreeMap<String, u8>) -> Result<()> {
        let body = json!({ "character": character, "feats": shown }).to_string();
        self.api(
            "POST",
            "/installs/me/feats/seen",
            Some(("application/json", body.as_bytes())),
        )?;
        Ok(())
    }

    /// `POST /installs/me/feats/seen` for the account: the tier shown for each account feat key.
    pub fn feats_seen_account(&mut self, shown: &BTreeMap<String, u8>) -> Result<()> {
        let body = json!({ "account": true, "feats": shown }).to_string();
        self.api(
            "POST",
            "/installs/me/feats/seen",
            Some(("application/json", body.as_bytes())),
        )?;
        Ok(())
    }

    /// `GET /upload/status`, as the server answered.
    pub fn server_status(&mut self) -> Result<Value> {
        Ok(self.api("GET", "/upload/status", None)?.json)
    }
}

fn check_group(key: &str) -> Result<()> {
    if !config::is_switchable(key) {
        return Err(Error::local(format!(
            "'{key}' is not a group that can be switched off"
        )));
    }
    Ok(())
}

fn is_link_code(code: &str) -> bool {
    let is_group = |g: &str| {
        g.len() == 4
            && g.bytes()
                .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
    };
    code.split_once('-')
        .is_some_and(|(a, b)| is_group(a) && is_group(b))
}

fn query_escape(value: &str) -> String {
    value
        .replace('+', "%2B")
        .replace('/', "%2F")
        .replace('=', "%3D")
}

/// One zstd frame, level 19, window 8 MiB: what the protocol reads.
fn zstd_frame(raw: &[u8]) -> Result<Vec<u8>> {
    let err = |e: std::io::Error| Error::local(e.to_string());
    let mut enc = zstd::stream::write::Encoder::new(Vec::new(), wire::LEVEL).map_err(err)?;
    enc.window_log(wire::WINDOW_LOG).map_err(err)?;
    enc.set_pledged_src_size(Some(raw.len() as u64))
        .map_err(err)?;
    enc.write_all(raw).map_err(err)?;
    enc.finish().map_err(err)
}

pub(super) fn load_by_header(dir: &Path, magic: &str) -> Vec<(String, Vec<Ev>)> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut files: Vec<PathBuf> = entries
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("scl"))
        .collect();
    files.sort();
    let mut out: Vec<(String, Vec<Ev>)> = Vec::new();
    for path in files {
        let Ok(bytes) = std::fs::read(&path) else {
            continue;
        };
        let Ok(p) = parse_scl(&bytes, magic) else {
            continue;
        };
        match out.iter_mut().find(|(n, _)| *n == p.character) {
            Some((_, events)) => events.extend(p.events),
            None => out.push((p.character, p.events)),
        }
    }
    out
}

fn load_payloads_by_header(
    dir: &Path,
    magic: &str,
) -> std::result::Result<Vec<(String, Vec<Ev>)>, String> {
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir)
        .map_err(|e| format!("{}: {e}", dir.display()))?
        .map(|e| e.map(|e| e.path()).map_err(|e| e.to_string()))
        .collect::<std::result::Result<Vec<_>, _>>()?
        .into_iter()
        .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("scl"))
        .collect();
    files.sort();
    let mut by_name: Vec<(String, Vec<Vec<Ev>>)> = Vec::new();
    for path in files {
        let bytes = std::fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
        let Ok(p) = parse_scl(&bytes, magic) else {
            continue;
        };
        match by_name.iter_mut().find(|(n, _)| *n == p.character) {
            Some((_, files)) => files.push(p.events),
            None => by_name.push((p.character, vec![p.events])),
        }
    }
    Ok(by_name
        .into_iter()
        .map(|(name, files)| {
            let events = crate::archive::merge_by(
                files,
                |e, h| std::hash::Hash::hash(&(e.ms, &e.text), h),
                |a, b| a.ms == b.ms && a.text == b.text,
            );
            (name, events)
        })
        .collect())
}

fn percent_encode(text: &str) -> String {
    text.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}
