# Narrating the video

`tools speak` is available to the main agent only, so the four narration clips are the one piece a
task agent cannot produce. Everything else is ready: the screens are captured, the text is written,
and `scripts/make-video.sh` assembles the final cut.

For each of the four files, run `tools speak` with `text` set to the contents of
`video/narration-N.txt` and `instructions` set to the delivery note below, then save the audio as
`video/narration-N.wav` in the repository.

| Clip | File | Delivery note (`instructions`) |
| --- | --- | --- |
| 1 | `narration-1.txt` | Calm, confident engineer explaining a real customer problem to a colleague. Measured pace, no salesmanship, slight lift on the three rules. |
| 2 | `narration-2.txt` | Same speaker, slightly faster and more technical, like walking someone through code you know well. |
| 3 | `narration-3.txt` | Warmer and a little more energetic, the part of the story that is about people getting jobs. |
| 4 | `narration-4.txt` | Slower and candid for the trade-offs, then a plain, unhurried close. |

Then:

```bash
bash scripts/make-video.sh            # writes video/alumnx-demo.mp4
```

Each slide lasts its narration plus one second. With no narration files present the script still
builds a silent cut, which is only for checking the visuals.

## If he records it himself instead

That is better, and it is what the brief is asking for. Open the live app, follow
[../VIDEO-SCRIPT.md](../VIDEO-SCRIPT.md), record the screen with a voice-over, keep it under three
minutes, and upload to Drive or YouTube unlisted. Do not show the `.env` file, the Vercel
environment variables page, or the MCP link.
