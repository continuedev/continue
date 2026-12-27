## Behaviour changes

- Secret scanning now checks the checksum that GitHub `ghp_` tokens carry. A value with that shape and a wrong checksum, such as a made-up token in a document or a test, is reported with medium confidence instead of high. It is still replaced wherever a token with a right checksum would be.
