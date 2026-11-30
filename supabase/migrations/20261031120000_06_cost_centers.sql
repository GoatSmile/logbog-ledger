-- Who carries a cost, separate from what it is for: a client who pays for a
-- tool the consultant uses, a household subscription, the company itself.
-- Set per billing handle, so every month imported for that handle follows.
alter table logbog.billing_keys
  add column cost_center text not null default '' check (length(cost_center) <= 100);
