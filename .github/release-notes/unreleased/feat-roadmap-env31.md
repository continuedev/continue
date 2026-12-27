## New

- `continuous serve`: `GET /state` has an `environment` field with what the model is told about the machine and the folder (the platform, the shell, the masked working folder, the git facts) and which fields are sent, so a client that drives the server can show which machine acts. It has the fields `continuous doctor env --json` prints, without `placements` and with `gathered`, and it holds `disclosure` only when the disclosure is off.
