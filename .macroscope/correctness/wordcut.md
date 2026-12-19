# WordCut review context

WordCut is a transcript editor. Trace a text edit through the source ranges, the
arranged sequence, the retained media plan, and the user-visible output. An edit
can look correct in the transcript but still lose speech on export.

- Source timestamps can move backwards or repeat after paste or paragraph
  reorder. Check the edited offsets for continuity. The original media stays
  immutable. Frame boundaries in FCPXML and sample boundaries in audio can
  legitimately differ by rounding. See docs/edit-safety.md.
- A pause is a span without labels. It may contain speech. Review suggestions
  and approved edits have different permissions. A partial retake suggestion
  can be intentional when a speaker corrects a date or number.
- Saved projects and edit plans intentionally retain deleted words for recovery.
  Clean text, captions and shareable reports must respect the selected output
  and its privacy contract. See SECURITY.md and docs/developers.md.
- Local Whisper can download model files. Sending recordings to Gemini requires
  an explicit cloud action. A local failure must never silently start cloud
  transcription.

Use a small synthetic example for a finding. Give the affected path, expected
and observed behavior, and one way to reproduce it. Never quote credentials,
personal media paths, or private transcripts in a review.
