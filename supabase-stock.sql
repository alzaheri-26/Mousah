alter table public.products
add column if not exists stock integer;

comment on column public.products.stock is 'Null = unlimited/unknown, 0 = sold out';
