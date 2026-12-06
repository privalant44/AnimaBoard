update public.budget_expense_lines
set category = 'social_charges'
where account in ('645100', '647000')
  and category is distinct from 'social_charges';
