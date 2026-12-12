# Ticket: Bus Route Search & Validation

## Acceptance Criteria
- Users can enter a source city and destination city and click Search Buses.
- `GET /search?from=<city>&to=<city>` returns HTTP 200 with a JSON array of available buses.
- Requests missing `from` or `to` return HTTP 400 with an error message.
- Injection or script payloads in query parameters must not cause HTTP 500 or unescaped HTML reflection.
