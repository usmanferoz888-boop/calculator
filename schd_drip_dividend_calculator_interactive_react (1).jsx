import React, { useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Info } from "lucide-react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip as RTooltip, CartesianGrid, AreaChart, Area } from "recharts";

// --- helpers ---
const fmtNumber = (n: number, digits = 2) =>
  n.toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: digits });

const fmtMoney = (n: number, digits = 2) =>
  (n < 0 ? "-" : "") +
  Math.abs(n).toLocaleString(undefined, {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: digits,
    minimumFractionDigits: digits,
  });

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

// Convert frequency to periods per year
const perYear = (freq: Frequency) => ({ monthly: 12, quarterly: 4, yearly: 1 }[freq]);

// Types
type Frequency = "monthly" | "quarterly" | "yearly";

type Inputs = {
  initialInvestment: number; // $
  sharePrice: number; // $ per share (start)
  dividendPerShareAnnual: number; // $ per share per year at start
  dividendFrequency: Frequency; // how often dividends are paid
  annualDividendGrowthPct: number; // % per year growth in dividend per share
  annualPriceGrowthPct: number; // % per year price appreciation
  extraContribution: number; // $ contribution per period (per the selected extraInvestFrequency)
  extraInvestFrequency: Frequency; // contribution cadence
  years: number; // simulation horizon
  reinvestDividends: boolean; // DRIP on/off
  dividendTaxPct: number; // immediate tax on dividends (if in taxable brokerage). 0 for tax-advantaged.
  expenseRatioPct: number; // annual fee drag (approx applied each period pro-rata)
};

// Default values tailored for SCHD-like behavior
const DEFAULTS: Inputs = {
  initialInvestment: 10000,
  sharePrice: 80,
  dividendPerShareAnnual: 2.60, // ~3.25% yield at $80
  dividendFrequency: "quarterly",
  annualDividendGrowthPct: 6.0,
  annualPriceGrowthPct: 5.0,
  extraContribution: 200, // per period (per extraInvestFrequency)
  extraInvestFrequency: "monthly",
  years: 20,
  reinvestDividends: true,
  dividendTaxPct: 0, // assume tax-advantaged by default
  expenseRatioPct: 0.06, // SCHD ER ≈ 0.06%
};

// Core simulation
function simulate(inputs: Inputs) {
  const P0 = inputs.sharePrice;
  const D0 = inputs.dividendPerShareAnnual;
  const nYears = inputs.years;

  const priceGrowth = inputs.annualPriceGrowthPct / 100;
  const divGrowth = inputs.annualDividendGrowthPct / 100;
  const er = inputs.expenseRatioPct / 100;
  const divTax = clamp(inputs.dividendTaxPct / 100, 0, 1);

  const divPayPeriods = perYear(inputs.dividendFrequency);
  const contribPeriods = perYear(inputs.extraInvestFrequency);

  // Sim at the finest cadence needed (LCM of both cadences)
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const lcm = (a: number, b: number) => (a * b) / gcd(a, b);
  const stepsPerYear = lcm(divPayPeriods, contribPeriods);

  // per-step derived values
  const erPerStep = Math.pow(1 - er, 1 / stepsPerYear) - 1; // as a negative drift
  const pricePerStep = Math.pow(1 + priceGrowth, 1 / stepsPerYear) - 1;
  const divGrowthPerStep = Math.pow(1 + divGrowth, 1 / stepsPerYear) - 1;

  let shares = inputs.initialInvestment / P0;
  let price = P0;
  let dividendPerShare = D0;
  let cash = 0; // idle cash between steps (contribs + dividends after tax before buying)

  const rows: any[] = [];
  let totalDividendsGross = 0;
  let totalDividendsNet = 0;
  let totalContribs = inputs.initialInvestment;

  for (let y = 1; y <= nYears; y++) {
    let dividendsThisYearGross = 0;
    let dividendsThisYearNet = 0;
    let contribsThisYear = 0;

    for (let s = 0; s < stepsPerYear; s++) {
      // Price evolves
      price *= 1 + pricePerStep;
      // Expense ratio drag (approx: reduces value, not shares). Model as negative cash flow proportionally to current value.
      const portfolioValueBeforeER = shares * price + cash;
      const erCost = portfolioValueBeforeER * (-erPerStep);
      cash -= erCost; // paying fees from cash; if negative, it will be covered by next buys implicitly

      // Dividend accrual only on exact dividend-paying steps
      const divStepInterval = stepsPerYear / divPayPeriods;
      if ((s + 1) % divStepInterval === 0) {
        const divGross = (dividendPerShare / divPayPeriods) * shares;
        const tax = divGross * divTax;
        const divNet = divGross - tax;
        dividendsThisYearGross += divGross;
        dividendsThisYearNet += divNet;
        totalDividendsGross += divGross;
        totalDividendsNet += divNet;
        cash += inputs.reinvestDividends ? divNet : 0; // hold as cash to reinvest immediately below
      }

      // Contributions on their cadence
      const contribStepInterval = stepsPerYear / contribPeriods;
      if ((s + 1) % contribStepInterval === 0) {
        cash += inputs.extraContribution;
        contribsThisYear += inputs.extraContribution;
        totalContribs += inputs.extraContribution;
      }

      // Reinvest: buy shares with any available cash (greedy)
      if (cash > 0) {
        const buy = Math.floor((cash / price) * 1e8) / 1e8; // allow fractional shares to 1e-8
        const cost = buy * price;
        shares += buy;
        cash -= cost;
      }

      // Dividend per share grows continuously across steps (approx)
      dividendPerShare *= 1 + divGrowthPerStep;
    }

    const yearEndValue = shares * price + cash;
    rows.push({
      year: y,
      endPrice: price,
      shares,
      endValue: yearEndValue,
      dividendsGross: dividendsThisYearGross,
      dividendsNet: dividendsThisYearNet,
      contribs: contribsThisYear,
    });
  }

  const final = rows[rows.length - 1];
  const starting = inputs.initialInvestment;
  const ending = final.endValue;
  const years = nYears;
  const cagr = years > 0 ? Math.pow(ending / starting, 1 / years) - 1 : 0;

  return {
    table: rows,
    totals: {
      starting,
      totalContribs,
      totalDividendsGross,
      totalDividendsNet,
      ending,
      shares: final.shares,
      endPrice: final.endPrice,
      yieldOnCost: (final.dividendsGross ?? 0) / starting,
      cagr,
    },
  };
}

export default function SCHDCalculator() {
  const [inp, setInp] = useState<Inputs>(DEFAULTS);

  const res = useMemo(() => simulate(inp), [inp]);

  const handleNum = (key: keyof Inputs) => (e: any) => {
    const v = Number(e.target.value.replace(/,/g, ""));
    setInp((s) => ({ ...s, [key]: isFinite(v) ? v : 0 }));
  };

  const handleFreq = (key: keyof Inputs) => (value: Frequency) => setInp((s) => ({ ...s, [key]: value }));

  const reset = () => setInp(DEFAULTS);

  const currencyHelp = (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <Info className="w-4 h-4 opacity-70" />
        </TooltipTrigger>
        <TooltipContent className="max-w-xs text-sm">
          Enter values in US dollars. Dividends are modeled per share per year. All growth rates are annualized percentages.
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );

  return (
    <div className="mx-auto max-w-7xl p-4 md:p-6 space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl md:text-3xl font-semibold">SCHD DRIP & Dividend Calculator</h1>
        <div className="text-sm opacity-70">Made for planning only — not financial advice.</div>
      </div>

      <Card className="shadow-sm">
        <CardHeader>
          <CardTitle className="text-lg">Inputs</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid md:grid-cols-3 gap-4">
            <div className="space-y-2">
              <div className="flex items-center gap-2"><Label>Initial Investment ($)</Label>{currencyHelp}</div>
              <Input inputMode="decimal" value={inp.initialInvestment} onChange={handleNum("initialInvestment")} />
            </div>
            <div className="space-y-2">
              <Label>Starting Share Price ($)</Label>
              <Input inputMode="decimal" value={inp.sharePrice} onChange={handleNum("sharePrice")} />
            </div>
            <div className="space-y-2">
              <Label>Dividend / Share (annual, $)</Label>
              <Input inputMode="decimal" value={inp.dividendPerShareAnnual} onChange={handleNum("dividendPerShareAnnual")} />
            </div>
            <div className="space-y-2">
              <Label>Dividend Frequency</Label>
              <Select value={inp.dividendFrequency} onValueChange={handleFreq("dividendFrequency") as any}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="monthly">Monthly</SelectItem>
                  <SelectItem value="quarterly">Quarterly</SelectItem>
                  <SelectItem value="yearly">Annually</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Annual Dividend Growth (%)</Label>
              <Input inputMode="decimal" value={inp.annualDividendGrowthPct} onChange={handleNum("annualDividendGrowthPct")} />
            </div>
            <div className="space-y-2">
              <Label>Share Price Growth (%)</Label>
              <Input inputMode="decimal" value={inp.annualPriceGrowthPct} onChange={handleNum("annualPriceGrowthPct")} />
            </div>
            <div className="space-y-2">
              <Label>Extra Contribution ($ per period)</Label>
              <Input inputMode="decimal" value={inp.extraContribution} onChange={handleNum("extraContribution")} />
            </div>
            <div className="space-y-2">
              <Label>Extra Invest Frequency</Label>
              <Select value={inp.extraInvestFrequency} onValueChange={handleFreq("extraInvestFrequency") as any}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="monthly">Monthly</SelectItem>
                  <SelectItem value="quarterly">Quarterly</SelectItem>
                  <SelectItem value="yearly">Annually</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Horizon (years)</Label>
              <Input inputMode="numeric" value={inp.years} onChange={handleNum("years")} />
            </div>
            <div className="space-y-2">
              <Label>Dividend Tax (%)</Label>
              <Input inputMode="decimal" value={inp.dividendTaxPct} onChange={handleNum("dividendTaxPct")} />
            </div>
            <div className="space-y-2">
              <Label>Expense Ratio (%)</Label>
              <Input inputMode="decimal" value={inp.expenseRatioPct} onChange={handleNum("expenseRatioPct")} />
            </div>
            <div className="flex items-center justify-between p-3 rounded-2xl bg-muted/40">
              <div>
                <Label className="font-medium">Reinvest Dividends (DRIP)</Label>
                <div className="text-xs opacity-70">If off, dividends are not added back into shares.</div>
              </div>
              <Switch checked={inp.reinvestDividends} onCheckedChange={(v) => setInp((s) => ({ ...s, reinvestDividends: v }))} />
            </div>
          </div>

          <div className="flex gap-3 pt-2">
            <Button variant="secondary" onClick={reset}>Reset</Button>
          </div>
        </CardContent>
      </Card>

      <div className="grid lg:grid-cols-3 gap-4">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="text-lg">Portfolio Growth</CardTitle>
          </CardHeader>
          <CardContent className="h-[320px]">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={res.table.map(r => ({ year: r.year, value: r.endValue, dividends: r.dividendsNet }))}>
                <defs>
                  <linearGradient id="g1" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#8884d8" stopOpacity={0.6}/>
                    <stop offset="95%" stopColor="#8884d8" stopOpacity={0}/>
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="year" />
                <YAxis tickFormatter={(v)=>`$${Math.round(v/1000)}k`} />
                <RTooltip formatter={(val: any)=>fmtMoney(Number(val))} />
                <Area type="monotone" dataKey="value" stroke="#8884d8" fillOpacity={1} fill="url(#g1)" />
              </AreaChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Summary</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 gap-2 text-sm">
              <div className="opacity-70">Total Contributions</div>
              <div className="text-right font-medium">{fmtMoney(res.totals.totalContribs)}</div>
              <div className="opacity-70">Ending Value</div>
              <div className="text-right font-medium">{fmtMoney(res.totals.ending)}</div>
              <div className="opacity-70">Final Shares</div>
              <div className="text-right font-medium">{fmtNumber(res.totals.shares, 4)}</div>
              <div className="opacity-70">Final Price</div>
              <div className="text-right font-medium">{fmtMoney(res.totals.endPrice)}</div>
              <div className="opacity-70">Dividends (Gross)</div>
              <div className="text-right font-medium">{fmtMoney(res.totals.totalDividendsGross)}</div>
              <div className="opacity-70">Dividends (After-Tax)</div>
              <div className="text-right font-medium">{fmtMoney(res.totals.totalDividendsNet)}</div>
              <div className="opacity-70">Yield on Cost (Yr {inp.years})</div>
              <div className="text-right font-medium">{(res.totals.yieldOnCost * 100).toFixed(2)}%</div>
              <div className="opacity-70">CAGR</div>
              <div className="text-right font-medium">{(res.totals.cagr * 100).toFixed(2)}%</div>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Year-by-Year Breakdown</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left">
                <tr className="border-b">
                  <th className="py-2 pr-2">Year</th>
                  <th className="py-2 pr-2 text-right">End Price</th>
                  <th className="py-2 pr-2 text-right">Shares</th>
                  <th className="py-2 pr-2 text-right">Contribs</th>
                  <th className="py-2 pr-2 text-right">Dividends (Gross)</th>
                  <th className="py-2 pr-2 text-right">Dividends (Net)</th>
                  <th className="py-2 pr-2 text-right">End Value</th>
                </tr>
              </thead>
              <tbody>
                {res.table.map((r:any)=> (
                  <tr key={r.year} className="border-b hover:bg-muted/40">
                    <td className="py-2 pr-2">{r.year}</td>
                    <td className="py-2 pr-2 text-right">{fmtMoney(r.endPrice)}</td>
                    <td className="py-2 pr-2 text-right">{fmtNumber(r.shares, 6)}</td>
                    <td className="py-2 pr-2 text-right">{fmtMoney(r.contribs)}</td>
                    <td className="py-2 pr-2 text-right">{fmtMoney(r.dividendsGross)}</td>
                    <td className="py-2 pr-2 text-right">{fmtMoney(r.dividendsNet)}</td>
                    <td className="py-2 pr-2 text-right">{fmtMoney(r.endValue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      <Separator />
      <div className="text-xs opacity-70 leading-relaxed">
        Assumptions: price, dividend growth, expense ratio and taxes are applied pro‑rata over the chosen simulation cadence; fractional shares allowed. This is an educational tool and not investment advice. SCHD specifics (yield, price, dividend growth) change over time — update inputs as needed.
      </div>
    </div>
  );
}
