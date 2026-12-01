//! Fetches the website's market and world figures for the addon's `Market.lua` and `World.lua`: at start and every
//! 30 minutes, only while uploading is on and this install is registered. A failed request keeps the last cache.

use crate::{feats, settings};
use std::time::Duration;

const FIRST: Duration = Duration::from_secs(20);
const EVERY: Duration = Duration::from_secs(30 * 60);

fn once() {
    let Ok(Some(mut session)) = feats::registered_session() else {
        return;
    };
    let cur = settings::load();
    if scarlet::upload::site_sync::refresh(&mut session, &cur.data) {
        scarlet::export::refresh_digest(&cur.folders(), &cur.data);
    }
}

pub fn spawn() {
    std::thread::spawn(|| {
        std::thread::sleep(FIRST);
        loop {
            once();
            std::thread::sleep(EVERY);
        }
    });
}
