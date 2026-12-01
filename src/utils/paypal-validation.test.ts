import assert from "node:assert/strict"
import { test } from "node:test"
import { paypalCapture, validatePayPalOrder } from "./paypal-validation.ts"

const expected = {
  orderId: "order-1",
  purchaseId: "purchase-1",
  amount: "0.10",
  currency: "USD",
}

function completedOrder() {
  return {
    id: expected.orderId,
    status: "COMPLETED",
    purchase_units: [
      {
        custom_id: expected.purchaseId,
        amount: { value: "0.10", currency_code: "USD" },
        payments: {
          captures: [
            {
              id: "capture-1",
              status: "COMPLETED",
              amount: { value: "0.10", currency_code: "USD" },
            },
          ],
        },
      },
    ],
  }
}

test("accepts a completed capture belonging to the pending purchase", () => {
  assert.equal(paypalCapture(completedOrder(), expected), "capture-1")
})

test("rejects incomplete or mismatched payments", () => {
  for (const change of [
    (order: ReturnType<typeof completedOrder>) => {
      order.id = "other"
    },
    (order: ReturnType<typeof completedOrder>) => {
      order.status = "APPROVED"
    },
    (order: ReturnType<typeof completedOrder>) => {
      order.purchase_units[0].custom_id = "other"
    },
    (order: ReturnType<typeof completedOrder>) => {
      order.purchase_units[0].amount.value = "0.01"
    },
    (order: ReturnType<typeof completedOrder>) => {
      order.purchase_units[0].payments.captures[0].status = "PENDING"
    },
    (order: ReturnType<typeof completedOrder>) => {
      order.purchase_units[0].payments.captures[0].amount.currency_code = "EUR"
    },
    (order: ReturnType<typeof completedOrder>) => {
      order.purchase_units[0].payments.captures.push(
        order.purchase_units[0].payments.captures[0]
      )
    },
  ]) {
    const order = completedOrder()
    change(order)
    assert.throws(() => paypalCapture(order, expected))
  }
})

test("validates the order before requesting a capture", () => {
  const order = completedOrder()
  order.status = "APPROVED"
  assert.doesNotThrow(() => validatePayPalOrder(order, expected))
  order.purchase_units[0].custom_id = "another-purchase"
  assert.throws(() => validatePayPalOrder(order, expected))
})
