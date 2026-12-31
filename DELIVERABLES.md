# Deliverables form: the eight answers

**Submitted 31 December 2026 at 12:32 IST.** The form returned "Submission received. Review feedback
will be sent to you by email." The architecture form was submitted earlier the same morning and
returned "Approach received. If you are eligible, we will send you an API key."

The video is served by jsDelivr straight from this public repository, so the link needs no Drive or
YouTube upload: it returns HTTP 200 with `content-type: video/mp4` and the exact file size. If the
video is replaced, the same URL picks up the new file once the edge cache expires.

Form: https://forms.gle/qhPwLFgRcu87NuwNA — due Sunday 3 January 2027, 23:59:59 IST.
Every field below is required, and the form is tied to `sfarooq8.fb@gmail.com`.

| Field | Answer |
| --- | --- |
| Full name | Mohammed Farooq Basha |
| Email | sfarooq8.fb@gmail.com |
| LinkedIn profile URL | https://linkedin.com/in/farooq-basha |
| Passout year | 2020 |
| Phone number | 9710347055 |
| GitHub repository URL | https://github.com/Farooqbasha008/alumnx-fde-agent |
| Deployed application URL | https://alumnx-fde-agent-five.vercel.app |
| Explanation video URL | https://cdn.jsdelivr.net/gh/Farooqbasha008/alumnx-fde-agent@main/video/alumnx-demo.mp4 |

The repository is public and the deployed app needs no login, so the "add us as a collaborator"
and "test login" notes in the form do not apply.

## The video, which is the only missing answer

Record it from [VIDEO-SCRIPT.md](VIDEO-SCRIPT.md): about 2:40, screen recording plus a voice-over.
Upload to Drive, YouTube (unlisted) or Loom, and check that anyone with the link can view it before
pasting the URL.

If it is being assembled instead of recorded, [video/HOW-TO-NARRATE.md](video/HOW-TO-NARRATE.md) has
the four narration clips and `bash scripts/make-video.sh` produces the cut.

## Before submitting

- Open the live link in a fresh private window and ask the fees question; the answer should name the
  6-week program, ₹20,060 and ₹25,000, and cite "3. Our programs and curriculum".
- Open `/dashboard`; it should show conversations, categories, both sentiment columns and a token
  table, not zeros.
- The video must not show the `.env` file, the Vercel environment variables page, or the MCP link.

## Form quirks worth knowing

- Google Forms rejected `+91 9710347055` with "Enter a valid phone number"; ten digits with no
  country code went through on the architecture form.
- Both Alumnx forms record the signed-in Google account, so fill them as `sfarooq8.fb@gmail.com`.
