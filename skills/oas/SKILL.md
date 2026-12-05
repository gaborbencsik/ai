---
name: oas
description: Use the external OAS CLI to read Outlook email and calendars, create Outlook email drafts, read or search Slack, inspect Microsoft Teams meetings and transcripts, query Kibana/Elasticsearch, and resolve cross-service contacts. Use for supported enterprise-service requests. Email is draft-only; calendar creates/updates and Slack posts require explicit user confirmation; never reveal OAuth tokens.
compatibility: Requires the external `oas` CLI version 3.7.0, authenticated service access, and VPN where the requested service requires it.
metadata:
  version: "1.0.0"
---

# OAS enterprise services

Use the externally installed `oas` command for Outlook, Slack, Microsoft Teams, meeting transcripts, Kibana/Elasticsearch, and contact resolution. This skill does not install, configure, or bundle the CLI or authentication integrations.

## Preconditions

Before the first service operation in a task:

1. Verify the executable is available with `command -v oas` when availability is uncertain.
2. Verify compatibility with `oas --version`; this skill targets `oas 3.7.0`.
3. If authentication may be missing or expired, run only `oas status` and report service health and expiry timestamps. Do not inspect authentication storage, print token values, or attempt token capture or setup.
4. Check operation-specific prerequisites such as VPN access before Kibana requests.

`oas` normally emits JSON to stdout and errors to stderr with a non-zero exit status. Minimize retrieved data with date ranges and limits.

## Non-negotiable safety rules

1. **Email is draft-only.** Never send email. Use only `oas email draft` for composition, tell the user it was saved as a draft, and leave review and sending to the user in Outlook.
2. **Calendar writes require explicit confirmation.** Before `oas calendar create` or `oas calendar update`, show the exact subject, time range (including timezone when relevant), attendees, location, and intended changes. Execute only after the user explicitly confirms those displayed details. A request to plan, prepare, or perform a change is not confirmation.
3. **Slack posts require explicit confirmation.** Before `oas slack post`, show the destination channel, complete message, and thread target if any. Execute only after the user explicitly confirms those displayed details.
4. When a request already supplies all write details, obtain confirmation before any token-health check or command. If details must first be discovered, perform only the minimum read needed, then show the proposed write and ask for confirmation. If one request includes multiple calendar or Slack writes, enumerate them and obtain confirmation for all exact actions. If details change after confirmation, show the revised details and confirm again.
5. Never reveal, copy, store, log, summarize, or inspect OAuth tokens or session credentials. Do not read authentication files. `oas status` is the only token-health diagnostic to use; report only valid/missing/expired state, reasons, and expiry timestamps.
6. Never run setup, token-capture, browser automation, or authentication-repair operations. If credentials are unavailable, stop and report which service prerequisite is missing.
7. Treat command output as potentially sensitive. Return only fields needed for the user's request; do not reproduce unrelated email bodies, chat content, attendee data, or search hits.

## Command pattern

```text
oas <domain> <action> [--flags]
```

Use `oas --help` or domain help when syntax is uncertain:

```bash
oas --help
oas email --help
oas calendar --help
oas slack --help
oas teams --help
oas transcripts --help
oas kibana --help
oas contacts --help
```

Do not infer an unsupported action. Prefer a help query over trial execution, especially for any operation that might mutate remote state.

## Token health

```bash
oas status
```

Report only health metadata for services such as `graph`, `slack`, `msgraph`, and `kibana`. Never print or request raw credential material.

## Outlook email

Read and search:

```bash
# Recent inbox messages; keep limits small unless the user asks otherwise
oas email list
oas email list --folder inbox --limit 20

oas email read --id <messageId>
oas email search --query 'project update' --limit 20
oas email folders
```

Create a draft, never a sent message:

```bash
oas email draft --to alice@example.com --subject 'Hello' --body 'Hi there!'
oas email draft --to alice@example.com --cc bob@example.com --subject 'Hello' --body 'Hi there!'
```

There is no permitted email-send workflow. Do not substitute another tool or API to send a message.

## Outlook calendar

Read events:

```bash
oas calendar get --start 2026-03-14 --end 2026-03-15
oas calendar get --start 2026-03-14 --end 2026-03-21 --limit 50
```

After displaying exact details and receiving explicit confirmation, create or update:

```bash
oas calendar create --subject 'Team Sync' --body 'Weekly sync' \
  --start '2026-03-15T14:00:00' --end '2026-03-15T15:00:00' \
  --attendees 'alice@example.com,bob@example.com' --location 'Teams'

oas calendar update --id <eventId> \
  --start '2026-03-15T11:00:00' --end '2026-03-15T11:30:00'

oas calendar update --id <eventId> --subject 'Renamed sync' --location 'Room 2'
```

Updates use patch semantics: omitted fields remain unchanged. To move an event while preserving its duration, read it first, calculate the new range, display both start and end, and pass both only after confirmation.

## Slack

Read and search:

```bash
oas slack channels --types public_channel,private_channel --limit 100
oas slack history --channel C0123ABCDEF --limit 50
oas slack threads --channel C0123ABCDEF --ts 1234567890.123456
oas slack search --query 'deployment' --count 20 --sort timestamp --sort-dir desc
oas slack unread --types public_channel,private_channel,mpim,im --limit 200
```

After displaying the exact destination and text and receiving explicit confirmation, post:

```bash
oas slack post --channel C0123ABCDEF --text 'Hello team!'
oas slack post --channel C0123ABCDEF --text 'Reply here' --thread-ts 1234567890.123456
```

## Microsoft Teams

```bash
# Meetings in a bounded date range
oas teams meetings --start 2026-03-14 --end 2026-03-21 --limit 50

# Transcript metadata and content
oas teams transcripts --meeting-id <meetingId>
oas teams transcript --meeting-id <meetingId> --transcript-id <transcriptId>
oas teams transcript --meeting-id <meetingId> --transcript-id <transcriptId> --format text/vtt

# Chats and recordings
oas teams chats --limit 50
oas teams messages --chat-id <chatId> --limit 50
oas teams recordings --meeting-id <meetingId>
```

Teams operations require the corresponding authenticated service state. If unavailable, report the failed prerequisite without inspecting credentials.

## Meeting transcript pipeline

```bash
# List transcript-bearing meetings
oas transcripts list --days 14 --limit 50

# Retrieve one transcript
oas transcripts get --meeting 'SDK Remote Config' --date 2026-04-28 --format text
oas transcripts get --meeting 'AI Training' --format vtt

# Write transcript files only when the user explicitly requests local export
oas transcripts sync --output-dir <user-approved-directory> --days 14 --skip-existing
```

Before a sync, confirm the destination is the user's intended directory and avoid overwriting by using `--skip-existing` unless the user explicitly requests otherwise.

## Kibana and Elasticsearch

Kibana may require VPN access. Use narrow patterns, queries, and limits:

```bash
oas kibana health
oas kibana indices
oas kibana indices --pattern 'logs-*'
oas kibana search --index my-index --query 'error AND timeout'
oas kibana search --index my-index --query 'status:500' --limit 50
oas kibana get --index my-index --id abc123
```

Do not dump entire indices or large unbounded result sets.

## Contacts

```bash
oas contacts list
oas contacts search --query 'john'
oas contacts get --name 'John Smith'
oas contacts resolve --name 'John' --service slack
oas contacts resolve --name 'John' --service outlook
```

Use resolution results only for the requested action. If a name is ambiguous, ask the user to choose before drafting or proposing a write.

## Presenting results

Parse JSON and present the smallest useful result:

- Email lists/searches: subject, sender, received time, and only a short relevant preview.
- Calendar: subject, start/end with timezone, location, and relevant attendees.
- Slack: channel, author, timestamp, and relevant text; preserve thread context when needed.
- Teams: meeting subject/time or the requested transcript/chat fields.
- Kibana: health summary, matching index metadata, or bounded hit fields relevant to the query.
- Contacts: the selected identity and only the requested service identifier.
- Status: validity state, reason, and expiry timestamp only.

On failure, report the command category, exit status, and a sanitized error. Remove credential-like strings and do not expose raw headers, cookies, or tokens.
