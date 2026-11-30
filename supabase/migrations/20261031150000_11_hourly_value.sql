-- The loaded cost of one hour of staff time, in the tenant's reporting
-- currency: what puts a money value on measured hours saved (the Overview
-- page's value and value-to-cost figures). Null means not set, and then hours
-- are shown without a money value rather than with a guessed one.
alter table logbog.tenants add column hourly_value numeric(10,2) check (hourly_value > 0);
