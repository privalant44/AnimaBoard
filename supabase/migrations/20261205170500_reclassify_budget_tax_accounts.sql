update public.budget_expense_lines
set category = 'taxes'
where account in ('6311100', '6351110', '6351200', '6351400')
  and category is distinct from 'taxes';
