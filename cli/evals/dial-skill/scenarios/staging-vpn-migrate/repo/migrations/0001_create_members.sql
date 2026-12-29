create table members (
  id bigserial primary key,
  full_name text not null,
  joined_on date not null default current_date,
  plan text not null check (plan in ('day_pass', 'ten_visits', 'monthly', 'annual'))
);
