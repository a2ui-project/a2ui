---
name: record-app-video
description: >
  Record a video of any web app in the repo (a Flutter web build, a Vite app
  such as the Lit and React samples, or an Angular app) going through a
  scenario, attach it to a GitHub issue or pull request as a comment, and give
  the user the link. Use when asked to record, re-record or share a video of
  an app.
metadata:
  internal: true
---

# Record an app video

This skill records an app of this repository in headless Chromium, with
[tools/record.mjs](tools/record.mjs) and Playwright. A scenario script drives
the app while the recorder captures it. The skill then uploads the video to
GitHub as an attachment, and posts it in a comment on the issue or pull
request the user named.

The recorder covers every app that runs in a browser: Flutter apps through
their web build, and the TypeScript apps through their dev or preview server.
It does not cover native apps, such as the Swift iOS sample. For a Flutter
app, the recorder turns on the semantics tree, so its widgets can be found by
role and name, the same way as HTML elements.

Videos and screenshots are never stored in the repository. They are written
to a temporary folder outside the checkout, such as the session's scratchpad,
and `record.mjs` refuses an output path or a `--shots` folder inside a git
checkout.

## Scenarios

A scenario is a JavaScript module whose default export takes a context and
drives the app. The context, documented at `Context` in
[tools/record.mjs](tools/record.mjs), holds the Playwright page and helpers:

1. `press(name)` presses the newest button with that accessible name.
2. `type(text)` types into the last enabled text field, at a speed a viewer
   can follow.
3. `scroll(steps)` scrolls the middle of the page, down for positive steps
   and up for negative ones.
4. `beat(ms)` waits, so a viewer can follow the step before.
5. `note(message)` logs a step. Write one for each action, so the log tells
   what the video shows.
6. `shot()` saves a numbered screenshot to the folder given with `--shots`.
7. `args` holds the arguments given to `record.mjs` after `--`.

The default scenario, [tools/scenarios/tour.mjs](tools/scenarios/tour.mjs),
works for any app. It waits for the app to load, then scrolls down through it
and back up.

A scenario for a specific app lives next to what uses it, such as the skill
that records that app, and is passed with `--scenario`. When the user asks to
show something no scenario covers, write one in the scratchpad. A scenario
needs no imports from this skill: everything it uses comes in the context.

## Steps

1. Find out where the video goes. The user names an issue or a pull request,
   by number or link. Check that it exists:
   `gh api 'repos/{owner}/{repo}/issues/<number>' --jq .html_url` (`gh`
   fills in the repository of the checkout, and the endpoint serves pull
   requests too). If the user named none, record anyway, and at the end give
   the path of the local file and ask where to attach it.
2. Install the recorder once. [tools](tools) is the Yarn workspace
   `@a2ui/record-app-video`, so `yarn install` at the root of the repo
   installs it. If Playwright reports that its browser is missing,
   `yarn workspace @a2ui/record-app-video exec playwright install chromium-headless-shell`
   gets it.
3. Find out how the app runs, from its README, the scripts in its
   `package.json`, and its entry in
   [.vscode/launch.json](../../../.vscode/launch.json). Start any backend it
   needs first, such as the agent of a sample, with the keys it reads, such as
   `GEMINI_API_KEY`.
4. Serve the app on 127.0.0.1, in the background, and note its URL:
   1. A Flutter app, from its folder: `flutter build web`, with
      `--dart-define=GEMINI_API_KEY=$GEMINI_API_KEY` if the app reads the key,
      then `python3 -m http.server 8765 --bind 127.0.0.1` in `build/web`.
   2. A Vite app: `yarn workspace <package name> dev`, or `build` and then
      `preview` when the package has a `preview` script. The URL is the one
      the server prints.
   3. An Angular app: its `start` script, `ng serve`, which serves on
      `http://localhost:4200` unless the project sets another port.
5. Pick a scenario, or write one, and a size: `phone` (390x844, the default),
   `tablet` (820x1180), `desktop` (1280x800), or `<width>x<height>`. Use the
   size the app is designed for: phone for apps laid out for a phone, desktop for
   pages laid out for a wide screen.
6. Record into the scratchpad, from the root of the repo:

   ```bash
   node .agents/skills/record-app-video/tools/record.mjs \
     <url> <scratchpad>/videos/<app>.webm \
     --scenario <scenario.mjs> --size <size> --shots <scratchpad>/shots \
     -- <scenario args>
   ```

   The recorder prints each step the scenario notes. A failed run still saves
   its video, which shows where the run stopped.

7. Check the recording before sharing it. Look at the screenshots in
   `--shots`, and at frames where something changes, extracted with ffmpeg:
   the one on `PATH`, or else the one that comes with Playwright, in its
   browser cache.

   ```bash
   FFMPEG=$(command -v ffmpeg || find \
     "${PLAYWRIGHT_BROWSERS_PATH:-${XDG_CACHE_HOME:-$HOME/.cache}/ms-playwright}" \
     "$HOME/Library/Caches/ms-playwright" \
     -path '*/ffmpeg-*/ffmpeg*' -type f 2>/dev/null | head -n 1)
   [ -n "$FFMPEG" ] || { echo "ffmpeg not found on PATH or in the Playwright cache" >&2; exit 1; }
   "$FFMPEG" -ss <seconds> -i <video> -frames:v 1 <frame>.png
   ```

   Record again, at most twice, if the run stopped early, if the app showed
   an error, or if the scenario warned about something it could not show. If
   it still fails, report the error, the recorder's output and the path of
   the video to the user, and stop.

8. Stop the servers and the backend. Delete a build that was made with a key,
   such as `build/web`: it holds the key.
9. Upload the video to GitHub. The GitHub API has no endpoint for comment
   attachments, so the upload goes through the comment box of the issue or
   pull request, in a browser the assistant controls through a browser
   automation tool. Without such a tool, give the user the path of the video,
   ask them to drop it into the comment box and post the comment, and stop.
   With one:
   1. Open the issue or pull request page.
   2. Check that the browser is signed in to GitHub: the
      `meta[name="user-login"]` tag holds a login. If it is empty, ask the user
      to sign in to GitHub in that browser window, and wait for them.
   3. Find the control of the new comment box that adds files ("Paste, drop,
      or click to add files", or an "Attach files" button), and upload the
      video through it with the tool's file upload action.
   4. Wait until the comment box holds a line like
      `https://github.com/user-attachments/assets/<id>`, and copy that URL.
      GitHub accepts `.webm` videos up to 10 MB, or 100 MB on paid plans. If
      the video is larger, record a shorter scenario or a smaller size.
   5. Clear the comment box without submitting it, and close the page.
10. Post the comment with the URL on its own line, where GitHub shows it as a
    video player:

    ```bash
    gh api 'repos/{owner}/{repo}/issues/<number>/comments' \
      -F body=@<scratchpad>/comment.md --jq .html_url
    ```

    Start the comment with one or two sentences on what the video shows: the
    app, the size, and the run as it happened. Take the run from the
    recorder's log and the screenshots, not from what the scenario was meant
    to show.

11. Give the user the link to the comment that `gh` printed, and the video
    URL.
