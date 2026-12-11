# Back up and restore all data (#16): design

## Why
Everything Ladeplan knows lives in one browser's `localStorage`: settings, overrides, extra drives, 120 days of history, the readings that consumption is learned from (#14, #57), and the logged charging behind the capacity estimate (#51). Losing it means losing weeks of learning. That can happen with a new phone, by clearing site data, or through Safari's 7-day eviction of a site that isn't on the home screen. There's no backend, so the owner needs a manual backup that's easy to make and safe to restore.

## Goals
- **Save:** one tap in Settings saves a backup file of the full stored state. On the phone this goes through the share sheet (Files, iCloud, a message to yourself); elsewhere the file downloads. Copy is the fallback.
- **Restore:** from the file or pasted text. The data is checked, and the owner confirms what will be replaced. The previous data can be brought back with Undo import.
- **Reminder:** Settings says when the last backup was made, and nudges after 30 days.

## Non-goals and anti-goals
- No automatic or cloud backup, no sync, no merging two devices' data. An import replaces everything.
- No short code or link. The data is tens of KB, and a URL would carry personal data.
- **Anti-goals:** an import that half-applies or corrupts the stored state, and a nudge on the main page or as a popup.

## Approaches
- **Chosen:** a JSON file with a small wrapper. Restoring writes the checked state to storage and reloads the page. Undo keeps the previous raw state under a second storage key.
  - Reloading avoids re-rendering every card and settings field by hand after replacing `S`, which is `const` and referenced everywhere.
- **Not chosen:**
  - Replacing `S` in place and re-rendering: more code paths, and easy to leave a field showing old values.
  - A merge-style import: out of scope, and ambiguous for history.

## Design
### Logic (`ladeplan.js`, pure, tested)
- **`DEF.backupAt: null`:** when a backup was last saved, in ms. `settingsFrom()` keeps a finite number, else `null`. It is part of the stored state, so a restored backup carries the time it was made. An import doesn't reset the reminder to now.
- **`backupFile(s, now)`** returns `{ name, text }`.
  - `name` is `ladeplan-backup-YYYY-MM-DD.json` (local date).
  - `text` is `JSON.stringify({ app:"ladeplan", version:BACKUP_VERSION, exported:now ms, data:s })`, with `s.backupAt` set to `now` in the data.
  - `BACKUP_VERSION = 1`.
- **`readBackup(text)`** returns `{ ok:true, s, exported, counts:{ history, readings, charges } }` or `{ ok:false, why }`.
  - `why` is one of:
    - `"Not a Ladeplan backup."`: it doesn't parse, `app` isn't `"ladeplan"`, or `data` isn't an object.
    - `"Made by a newer version of Ladeplan."`: `version > BACKUP_VERSION`.
  - `s` is `settingsFrom(JSON.stringify(data))`, so it's checked exactly like stored data on load.
  - The counts are from `s`: history entries, history readings, and logged charging sessions.
- **`backupNote(s, now)`** returns a string.
  - With no `backupAt`: `"No backup yet."`
  - Under 30 days: `"Last backup {today | yesterday | D Mon}."`
  - 30 days or more: `"Last backup N days ago. Save one now?"`

### Page (`index.html`)
- **Placement:** a new **Backup** card in Settings, before "Data & forecast".
  - The note is `backupNote()`.
  - Buttons: **Save backup**, **Copy**, **Restore backup**.
  - It replaces the "Settings are stored on this device only." line with the backup note's context.
- **Save backup:**
  - **With file sharing:** build a `File` from `backupFile()` (type `application/json`). If `navigator.canShare({files})`, call `navigator.share`. Success sets `S.backupAt` and saves; a cancel (AbortError) changes nothing.
  - **Without file sharing:** download through a temporary `<a download>` and an object URL, then set `backupAt`.
- **Copy:** clipboard. Success sets `backupAt`. On failure, show the text in a read-only box, as History's CSV copy does, and don't set `backupAt`.
- **Restore backup:** opens a panel with **Choose file** and a paste box.
  - **Choose file:** a hidden `<input type="file">` with no `accept`; iOS greys out `.json` with some accept values.
  - **Paste box:** a **Check** button reads what was pasted.
  - Either source goes through `readBackup()`.
    - **On error:** show `why`.
    - **On success:** show "Backup from {date time}: {n} history entries, {n} readings, {n} charging sessions. Replace everything on this device?" with **Replace** and **Cancel**.
- **Replace:**
  1. Store `{ at:now, raw:localStorage[STORE] }` under `ladeplan.v1.undo`.
  2. Write `JSON.stringify(s)` to `STORE`.
  3. Reload the page.
- **Undo import:** shown in the Backup card while the undo key exists, as "Undo import (back to the data from before {date time})".
  - It writes `raw` back, or removes `STORE` if `raw` was null, deletes the undo key, and reloads.
  - The next import overwrites the undo key.
- **No browser dialogs** (`confirm` and similar). All confirmation is inline.

### Docs
CLAUDE.md gets a new item, 5l (Backup), and the "stored on this device only" mention in 7.

## Left to the builder
The exact layout of the Backup card within the existing `.card.set` styles, and focus handling after each step.
