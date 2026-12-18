const usd = new Intl.NumberFormat(undefined, {
  style: 'currency',
  currency: 'USD',
  currencyDisplay: 'code',
  maximumFractionDigits: 6,
});

export function money(value: number): string {
  return value > 0 && value < 0.000001 ? `< ${usd.format(0.000001)}` : usd.format(value);
}

const usdRounded = new Intl.NumberFormat(undefined, {
  style: 'currency',
  currency: 'USD',
  currencyDisplay: 'code',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** An amount rounded to cents for an overview. A positive amount below one cent reads "< 0.01". */
export function roundedMoney(value: number): string {
  return value > 0 && value < 0.005 ? `< ${usdRounded.format(0.01)}` : usdRounded.format(value);
}

export const usageGaps: Record<string, string> = {
  connection_usage_pending: 'Connection usage pending until the call ends',
  final_connection_usage_unconfirmed: 'Final connection usage missing',
  amount_unavailable: 'Price unavailable',
  payer_unknown: 'Payer unknown',
  model_usage_unconfirmed: 'Model usage confirmation pending',
  hosted_tool_amount_unavailable: 'Hosted tool price unavailable',
  summary_usage_unconfirmed: 'Summary usage missing',
  summary_model_rate_unavailable: 'Summary model price unavailable',
  tool_usage_unconfirmed: 'Tool usage missing',
  tool_amount_unavailable: 'Tool price unavailable',
  token_pricing_incomplete: 'Some tokens have no confirmed price',
  standby_usage_unavailable: 'Standby usage unavailable',
  usage_crosses_period_boundary: 'Usage spans the start or end of this period',
};
