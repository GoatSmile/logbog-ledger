-- What an API import actually read, so a figure can be traced to a vendor
-- response: the request (without secrets), how many records came back, a
-- SHA-256 of the raw response body, and when it was fetched. The body itself
-- is never stored.
alter table logbog.import_runs
  add column endpoint text not null default '' check (length(endpoint) <= 500),
  add column records int check (records >= 0),
  add column response_sha256 text check (response_sha256 ~ '^[0-9a-f]{64}$'),
  add column fetched_at timestamptz;
