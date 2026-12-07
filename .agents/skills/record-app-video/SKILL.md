---
name: record-app-video
description: >
  Record a video of any web app in the repo (a Flutter web build, a Vite app
  such as the Lit and React samples, or an Angular app) going through a
  scenario, attach it to a GitHub issue or pull request as a comment, and give
  the user the link. Use when asked to record, re-record or share a video of
  an app.
---

# Record an app video

This skill records an app of this repository in headless Chromium, with
[tools/record.mjs](tools/record.mjs) and Playwright. A scenario script drives
the app while the recorder captures it. The skill then uploads the video to
GitHub as an attachment, and posts it in a comment on the issue or pull
request the user named.

Every app in the repository can run on the web, so the recorder covers all of
them: Flutter apps through their web build, and the TypeScript apps through
their dev or preview server. For a Flutter app, the recorder turns on the
semantics tree, so its widgets can be found by role and name, the same way
as HTML elements.

Videos are never stored in the repository. The recording is written to the
scratchpad, outside the checkout, and `record.mjs` refuses a path inside a
git checkout.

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

The scenarios in [tools/scenarios](tools/scenarios):

1. [tour.mjs](tools/scenarios/tour.mjs), the default, works for any app. It
   waits for the app to load, then scrolls down through it and back up.
2. [simple-chat.mjs](tools/scenarios/simple-chat.mjs) takes a chat app under
   `samples/simple_chat` through its main flow. Jane, described in
   [simple-chat-persona.mjs](tools/scenarios/simple-chat-persona.mjs), sends
   the default prompt and answers the assistant's questions. She presses the
   options the assistant offers, types one answer next to them to show that
   typing still works, and types every answer when there are no options.
   After answering how many people eat at home, she pauses the answer, adds
   that the kitchen is open to the living room, and resumes. The run ends on
   the recommendation. To show more after it, pass `-- --then <message>`, once
   per message.

When the user asks to show something these scenarios do not cover, write a
scenario for it in the scratchpad, and pass it with `--scenario`. A scenario
outside this folder needs no imports: everything it uses comes in the
context. Add it to [tools/scenarios](tools/scenarios), and list it here, only
when it is likely to be recorded again.

## Steps

1. Find out where the video goes. The user names an issue or a pull request,
   by number or link. Check that it exists:
   `gh api repos/<owner>/<repo>/issues/<number> --jq .html_url` (this works
   for pull requests too). If the user named none, record anyway, and at the
   end give the path of the local file and ask where to attach it.
2. Install the recorder once, in [tools](tools): `npm install`. The
   Playwright version is pinned to the browser in
   `~/Library/Caches/ms-playwright`. If that browser is missing,
   `npx playwright install chromium-headless-shell` gets it.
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
   size the app is designed for: phone for the chat samples, desktop for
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
   `--shots`, and at frames where something changes, extracted with the
   ffmpeg that comes with Playwright:

   ```bash
   ~/Library/Caches/ms-playwright/ffmpeg-1011/ffmpeg-mac \
     -ss <seconds> -i <video> -frames:v 1 <frame>.png
   ```

   Record again if the run stopped early, if the app showed an error, or if
   the scenario warned about something it could not show.

8. Stop the servers and the backend. Delete a build that was made with a key,
   such as `build/web`: it holds the key.
9. Upload the video to GitHub. The GitHub API has no endpoint for comment
   attachments, so the upload goes through the comment box of the issue or
   pull request, in the browser driven by the Chrome DevTools MCP server:
   1. Open the issue or pull request page.
   2. Check that the browser is signed in to GitHub: the
      `meta[name="user-login"]` tag holds a login. If it is empty, ask the user
      to sign in to GitHub in that browser window, and wait for them.
   3. In a snapshot of the page, find the control of the new comment box that
      adds files ("Paste, drop, or click to add files", or an "Attach files"
      button), and pass it and the video to `upload_file`.
   4. Wait until the comment box holds a line like
      `https://github.com/user-attachments/assets/<id>`, and copy that URL.
      GitHub accepts `.webm` videos up to 10 MB, or 100 MB on paid plans. If
      the video is larger, record a shorter scenario or a smaller size.
   5. Clear the comment box without submitting it, and close the page.
10. Post the comment with the URL on its own line, where GitHub shows it as a
    video player:

    ```bash
    gh api repos/<owner>/<repo>/issues/<number>/comments \
      -F body=@<scratchpad>/comment.md --jq .html_url
    ```

    Start the comment with one or two sentences on what the video shows: the
    app, the size, and the run as it happened. Take the run from the
    recorder's log and the screenshots, not from what the scenario was meant
    to show.

11. Give the user the link to the comment that `gh` printed, and the video
    URL.
