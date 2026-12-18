# Practiquemos-Archive

A public archive for Spanish teaching classes.

## Google Drive archive sync

The GitHub Actions workflow in `.github/workflows/google-drive-archive.yml`
runs weekly and can also be started manually from the Actions tab. It reads
three dedicated Drive folders (one per account) and proposes changes in a pull
request; it does not write to Drive or delete archived files. Only native
Google Docs are exported, as both PDF and DOCX, into `archive/google-drive/`.

**The repository and its pull requests are public.** Put only teaching
materials already reviewed and approved for public access in the configured
Drive folders and their subfolders. Do not include student names, grades,
private class records, or other sensitive information. The workflow currently
skips Drive files that are not Google Docs.

### One-time setup

1. In Google Cloud, enable the Google Drive API and create a service account.
2. Share each account's reviewed folder with the same service account email as
   a Viewer. If one of the accounts blocks external sharing, its administrator
   must allow this or you will need a different authentication setup.
3. Add the service account JSON key as the repository Actions secret
   `GOOGLE_SERVICE_ACCOUNT_JSON`.
4. Add the three folder IDs, separated by commas, as the repository Actions
   variable `DRIVE_FOLDER_IDS`. They are archived as `account-1`, `account-2`,
   and `account-3` in the same order.
5. In repository **Settings > Actions > General**, allow GitHub Actions to
   create pull requests.

The workflow requests the `drive.readonly` OAuth scope. It needs no Google
Drive write permissions. Each run updates or opens
`automation/google-drive-archive` as a pull request for review. Review and merge
the PR to publish updates. Files removed or renamed in Drive are not deleted
from the archive automatically.
