## Fixes

- Loop inbox: a held call whose `command` is blank is no longer shown as a blank line. With no file path in the call, "Allow once" covers exactly these arguments, so every argument is now shown, in the chat panel and in `cn`. With a file path, "Allow once" covers the tool and that file as before, and the path is shown.
