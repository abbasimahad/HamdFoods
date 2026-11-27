import {
  ExpenseAccountGroupForm,
  ExpenseGroupForm,
  ExpenseGroupStatusForm,
} from "@/components/accounting/expense-group-forms";
import { PageHeader } from "@/components/layout/page-header";
import { Card } from "@/components/ui/card";
import { ResponsiveContainer } from "@/components/ui/responsive-container";
import { hasPermission } from "@/modules/access/domain/principal";
import {
  listExpenseAccountsForGrouping,
  listExpenseGroups,
} from "@/server/accounting/prisma-expense-group-repository";
import { requirePermission } from "@/server/auth/server-guards";

export default async function Page({ searchParams }: { searchParams: Promise<{ edit?: string }> }) {
  const principal = await requirePermission("accounting.view");
  const canManage = hasPermission(principal, "accounting.manage");
  const [groups, accounts, params] = await Promise.all([
    listExpenseGroups(),
    listExpenseAccountsForGrouping(),
    searchParams,
  ]);
  const editing = groups.find((group) => group.id === params.edit);
  const budgetTotal = groups
    .filter((group) => group.active && group.budgetPercent)
    .reduce((total, group) => total + Number(group.budgetPercent), 0);
  return (
    <ResponsiveContainer>
      <PageHeader
        title="Expense Groups"
        description="Expense heads with a budget as a percentage of net sales. Each expense account belongs to one group; the Expenses and Sales vs Expense Analysis reports total by group."
      />
      {canManage ? (
        <Card className="mb-5 p-4">
          <h2 className="mb-3 font-semibold">
            {editing ? `Edit ${editing.code}` : "Add expense group"}
          </h2>
          <ExpenseGroupForm key={editing?.id ?? "new"} {...(editing ? { initial: editing } : {})} />
        </Card>
      ) : null}
      <Card className="mb-5 overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-[var(--surface)]">
            <tr>
              {["Code", "Expense group", "Budget %", "Accounts", "Status", ""].map((heading) => (
                <th className="p-3 text-left" key={heading}>
                  {heading}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y">
            {groups.map((group) => (
              <tr key={group.id}>
                <td className="p-3">{group.code}</td>
                <td className="p-3">{group.name}</td>
                <td className="p-3">
                  {group.budgetPercent ? `${Number(group.budgetPercent)}%` : "—"}
                </td>
                <td className="p-3">{group.accountCount}</td>
                <td className="p-3">{group.active ? "Active" : "Inactive"}</td>
                <td className="p-3">
                  {canManage ? (
                    <div className="flex gap-3">
                      <a className="text-sm text-[var(--accent)]" href={`?edit=${group.id}`}>
                        Edit
                      </a>
                      <ExpenseGroupStatusForm active={group.active} id={group.id} />
                    </div>
                  ) : null}
                </td>
              </tr>
            ))}
            <tr className="font-semibold">
              <td className="p-3" colSpan={2}>
                Total budget (active groups)
              </td>
              <td className="p-3">{Number(budgetTotal.toFixed(4))}%</td>
              <td className="p-3" colSpan={3} />
            </tr>
          </tbody>
        </table>
      </Card>
      <Card className="overflow-x-auto">
        <h2 className="p-4 pb-0 font-semibold">Expense accounts</h2>
        <table className="w-full text-sm">
          <thead className="bg-[var(--surface)]">
            <tr>
              {["Code", "Account", "Expense group"].map((heading) => (
                <th className="p-3 text-left" key={heading}>
                  {heading}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y">
            {accounts.map((account) => (
              <tr className={account.active ? "" : "text-[var(--muted)]"} key={account.id}>
                <td className="p-3">{account.code}</td>
                <td className="p-3">
                  {account.name}
                  {account.active ? "" : " (inactive)"}
                </td>
                <td className="p-3">
                  {canManage ? (
                    <ExpenseAccountGroupForm
                      accountId={account.id}
                      expenseGroupId={account.expenseGroupId}
                      groups={groups}
                    />
                  ) : (
                    (account.expenseGroup?.name ?? "—")
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </ResponsiveContainer>
  );
}
