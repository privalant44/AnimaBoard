update public.budget_expense_lines
set category = 'salaries'
where account in ('641100', '641300')
  and category is distinct from 'salaries';
