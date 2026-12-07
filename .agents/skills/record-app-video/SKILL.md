---
name: record-app-video
description: >
  Record a phone-size video of a simple chat sample app under
  samples/simple_chat going through its main flow, attach it to a GitHub
  issue or pull request as a comment, and give the user the link. Use when
  asked to record, re-record or share a video of a sample app.
---

# Record an app video

This skill records a sample app under `samples/simple_chat` going through the
same flow at phone size, so the apps can be compared by watching. It records
with [tools/record.mjs](tools/record.mjs), uploads the video to GitHub as an
attachment, and posts it in a comment on the issue or pull request the user
named.

Videos are never stored in the repository. The recording is written to the
scratchpad, outside the checkout, and `record.mjs` refuses a path inside a
git checkout.

The driver works for the Flutter apps, through their semantics tree, and for
web apps whose buttons have the same names: Send, Pause, Resume, Cancel and
"Send and resume".

## The flow

Jane, described in [tools/persona.mjs](tools/persona.mjs), sends the default
prompt and answers the assistant's questions. When the assistant offers
options, as apps with generated UI do, she presses the one that fits her. She
types just one answer, the width of the gap, even though options are on
screen, to show that typing still works next to them. When the assistant
offers no options, as in the text-only app, she types every answer. After
answering how many people eat at home, she pauses the answer, adds that the
kitchen is open to the living room, and resumes. The run ends on the
recommendation, and scrolls up through it and back.

To show more after the recommendation, pass `--then` with a message for Jane
to type, once per message.

## Steps

1. Find out where the video goes. The user names an issue or a pull request,
   by number or link. Check that it exists:
   `gh api repos/<owner>/<repo>/issues/<number> --jq .html_url` (this works
   for pull requests too). If the user named none, record anyway, and at the
   end give the path of the local file and ask where to attach it.
2. Install the driver once, in [tools](tools): `npm install`. The Playwright
   version is pinned to the browser in `~/Library/Caches/ms-playwright`. If
   that browser is missing, `npx playwright install chromium-headless-shell`
   gets it.
3. Build the app for the web with the key, and serve it on 127.0.0.1 in the
   background. For a Flutter app, from its folder, such as
   `samples/simple_chat/text_only/pkgs/app`:
   `flutter build web --dart-define=GEMINI_API_KEY=$GEMINI_API_KEY`, then
   `python3 -m http.server 8765 --bind 127.0.0.1` in `build/web`.
4. Record into the scratchpad, from the root of the repo:

   ```bash
   node .agents/skills/record-app-video/tools/record.mjs \
     http://127.0.0.1:8765 <scratchpad>/videos/<sample>.webm \
     --shots <scratchpad>/shots
   ```

   The driver prints each step: what the assistant offered and what Jane
   pressed or typed.

5. Check the recording before sharing it. Look at the screenshots in
   `--shots`, one per answer, and at frames around the pause, extracted with
   the ffmpeg that comes with Playwright:

   ```bash
   ~/Library/Caches/ms-playwright/ffmpeg-1011/ffmpeg-mac \
     -ss <seconds> -i <video> -frames:v 1 <frame>.png
   ```

   Record again if an answer failed, if the run stopped before the
   recommendation, or if the driver warns that no answer was typed in an app
   that offered options.

6. Stop the server and delete `build/web`: it holds the key.
7. Upload the video to GitHub. The GitHub API has no endpoint for comment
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
      GitHub accepts `.webm` videos up to 10 MB, or 100 MB on paid plans.
   5. Clear the comment box without submitting it, and close the page.
8. Post the comment with the URL on its own line, where GitHub shows it as a
   video player:

   ```bash
   gh api repos/<owner>/<repo>/issues/<number>/comments \
     -F body=@<scratchpad>/comment.md --jq .html_url
   ```

   Start the comment with one or two sentences on what the video shows: the
   app, the screen size, and the flow as it happened. Take the flow from the
   driver's log and the screenshots, not from what the flow was meant to
   show.

9. Give the user the link to the comment that `gh` printed, and the video URL.
