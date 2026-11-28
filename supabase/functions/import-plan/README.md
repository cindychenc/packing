# import-plan

"Import a plan" in the new-trip pop-up. Given a public link, a PDF, or the text of a spreadsheet the app couldn't read on its
own, Claude reads the plan and returns it as phases → stops with nights, a start date if there is one, a line per day, and
up to 5 lines it couldn't place. The app shows the result to check before anything is added.

- Links are fetched here. Google Sheets and Docs links are read as their CSV / text export, so they work when shared with
  "anyone with the link". Pages behind a sign-in come back as `{ found: false, why: 'private' }`, and the app says what to do instead.
- Only public http(s) hosts are fetched: no localhost or private network addresses. Pages and files up to about 4 MB.
- A neat .csv or .xlsx (a place and nights on each row) is still read in the browser, instantly and for free.
- Signed-in people only, up to 20 imports a day (counted in `ai_drafts` as kind `paste`). About a cent per import.

## Set up

Uses the same `ANTHROPIC_API_KEY` secret as `draft-trip`. Deploy it either way:
- Dashboard: **Edge Functions → Deploy a new function → Via editor**, name it `import-plan`, paste `index.ts`, deploy.
- Command line: `supabase functions deploy import-plan --project-ref uebwqwyecdlbtmuxnwdm`
