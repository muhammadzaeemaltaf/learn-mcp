---
name: monthly-sales-review
description: Prepare a monthly sales review for your company, with charts, the orders behind them and recommendations. Use when asked for a monthly review, a sales summary for a month, or how a month went.
metadata:
  version: "1.1"
---
# Monthly sales review

1. **Pick the month.** Use the month the user named. If they named none, use the last full month, and say which month you used.
2. **Trend.** Call `get_sales_summary` with `group_by: "month"`, over a range that ends with that month and starts a few months earlier, so there is something to compare with.
3. **What sold, and who bought.** Call `get_sales_summary` with `group_by: "product"`, then `group_by: "customer"`, both for the month only.
4. **Detail.** Call `list_orders` for the month to check anything unusual, such as one very large order. Follow `nextCursor` only if the question needs more orders.
5. **Targets.** If a `company-playbook` skill is available, load it and compare the month with its sales target. Sales are in PKR: if the playbook's currency is different, say so and do not compare the numbers. If there is none, compare with earlier months and do not invent a target.

The tools show their own charts and tables. Do not redraw them.

## The summary

Keep it short: the month's total and how it compares, the products and customers that stand out, anything unusual, and two or three recommendations that follow from the figures. Say when a month has no orders or too little data to judge.
