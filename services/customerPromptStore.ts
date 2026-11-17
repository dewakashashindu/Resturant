/**
 * "The order was just confirmed at the cart - ask for the customer's details on
 * the bill screen that is about to open."
 *
 * A one-shot flag, held in memory and cleared by the first screen that reads it.
 *
 * Why not a route param: a param belongs to the screen instance and never goes
 * away. Any remount, back-navigation or fast refresh re-runs the effect that
 * reads it, and the popup opens again - including on a bill the steward picked
 * by hand from the list. A flag that is consumed once cannot do that: the second
 * reader gets nothing.
 *
 * Only the cart arms it. Opening a bill from the operation screen, from table
 * selection, or from anywhere else never touches this module, so those entries
 * can never raise the popup.
 */
type ArmedPrompt = {
  tableNo: string;
  invoiceNo: string;
  armedAt: number;
};

// A push to the bill screen takes a few hundred milliseconds. If the flag is
// still sitting here after this long, the navigation it was armed for never
// happened (a failed save, a crash, a back press) and it must not be spent on
// some later visit.
const ARM_TTL_MS = 2 * 60 * 1000;

let armed: ArmedPrompt | null = null;

const sameBill = (armedPrompt: ArmedPrompt, tableNo: string, invoiceNo: string) => {
  const table = String(tableNo ?? '').trim();
  const invoice = String(invoiceNo ?? '').trim();
  if (armedPrompt.tableNo && table && armedPrompt.tableNo.trim() === table) return true;
  if (armedPrompt.invoiceNo && invoice && armedPrompt.invoiceNo.trim() === invoice) return true;
  // Neither side knows the table (a takeaway bill still being minted): the
  // arrival that follows is the one this was armed for.
  return !armedPrompt.tableNo && !armedPrompt.invoiceNo;
};

export const armCustomerPrompt = (tableNo: string, invoiceNo: string) => {
  armed = {
    tableNo: String(tableNo ?? '').trim(),
    invoiceNo: String(invoiceNo ?? '').trim(),
    armedAt: Date.now(),
  };
  console.log('[CustomerPrompt] armed for', armed.tableNo || '(no table)', armed.invoiceNo || '(no invoice)');
};

/** Called when the order was not saved after all, so nothing should be asked. */
export const disarmCustomerPrompt = () => {
  if (!armed) return;
  armed = null;
  console.log('[CustomerPrompt] disarmed');
};

/**
 * Reads the flag and clears it in the same breath. The first caller wins; every
 * later caller - a remount, a re-render of the same screen, a second bill
 * screen in the stack - gets `false`.
 */
export const consumeCustomerPrompt = (tableNo: string, invoiceNo: string): boolean => {
  if (!armed) {
    console.log('[CustomerPrompt] no flag for this arrival - popup stays closed');
    return false;
  }
  if (Date.now() - armed.armedAt > ARM_TTL_MS) {
    armed = null;
    console.log('[CustomerPrompt] flag expired before the bill screen opened');
    return false;
  }
  if (!sameBill(armed, tableNo, invoiceNo)) {
    console.log('[CustomerPrompt] flag belongs to another bill - popup stays closed');
    return false;
  }
  armed = null;
  console.log('[CustomerPrompt] consumed - asking for the customer details');
  return true;
};
