-- Add to the server-owned catalogue so existing native builds and web clients
-- receive the new brand without changing previously submitted reports.
insert into public.report_brands (name, slug, sort_order, is_active)
values ('Lone Oak Coffee', 'lone-oak-coffee', 40, true)
on conflict (slug) do update
set name = excluded.name,
    sort_order = excluded.sort_order,
    is_active = excluded.is_active;
