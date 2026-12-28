# iWork Mate

Chrome side panel that signs in to iWork, adds your daily tasks and closes the pending ones.

## Install
1. Open `chrome://extensions` (Edge: `edge://extensions`).
2. Turn on **Developer mode**.
3. Click **Load unpacked** and choose the `extension` folder.
4. Pin **iWork Mate** from the puzzle-piece menu, then click its icon.

Keep the folder where it is: the browser loads the extension from there.

## Update
After any file changes, open `chrome://extensions`, press the reload arrow on the iWork Mate card, then reopen the panel. Your sign-in and defaults are kept. Do not use **Remove**, which deletes them.

## Files
- `background.js`: tabs, add/update jobs, daily schedule
- `lib/site.js`: iWork URLs, session, page parsing
- `lib/inpage.js`: fills the real iWork forms
- `sidepanel.*`: the interface

If iWork adds columns or dropdown values to Add Task, the panel picks them up on its own. If it renames the form or moves pages, edit `lib/site.js` and `lib/inpage.js`.
