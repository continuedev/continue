## Fixes

- **Copy as patch** on an `edit_existing_file` card appears once the diff is accepted, so the patch no longer keeps removed lines or, in JetBrains, replaces the file with "not implemented".
- A patch of a file that `edit_existing_file` created is a new-file patch that `git apply` accepts.
- **Copy as patch** in JetBrains names the file from the repository root instead of copying nothing or naming it from the workspace folder.
- **Copy as patch** is no longer offered for an edit that failed or was rejected, where it could copy the model's sketch as the whole file.
- **Copy as patch** says that git could not be reached, where asking for the repository root fails, and its JetBrains tooltip says the patch has LF line endings.
- **Open in editor** works for a code block tagged `constructor` or `__proto__`.
- **Copy as patch** on a find-and-replace card copies what the file holds when only some of the diff was accepted, instead of the whole edit that was asked for.
