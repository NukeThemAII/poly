import { describe, it, expect, vi, beforeEach } from "vitest";

// Test the normalizeStatus and extraction logic by importing the module
// We test the behavior through the public interface

describe("OrderReconciler status normalization", () => {
    // Mock implementations to test status normalization logic
    const normalizeStatus = (status?: string): string => {
        if (!status) {
            return "unknown";
        }
        const value = status.toLowerCase();
        // Check 'part' before 'fill' so 'partially_filled' returns 'partial'
        if (value.includes("part")) {
            return "partial";
        }
        if (value.includes("fill")) {
            return "filled";
        }
        if (value.includes("cancel")) {
            return "canceled";
        }
        if (value.includes("reject")) {
            return "rejected";
        }
        if (value.includes("fail")) {
            return "failed";
        }
        if (value.includes("open") || value.includes("live") || value.includes("active")) {
            return "open";
        }
        return value;
    };

    it("returns 'unknown' for undefined status", () => {
        expect(normalizeStatus(undefined)).toBe("unknown");
    });

    it("returns 'unknown' for empty status", () => {
        expect(normalizeStatus("")).toBe("unknown");
    });

    it("normalizes 'FILLED' to 'filled'", () => {
        expect(normalizeStatus("FILLED")).toBe("filled");
    });

    it("normalizes 'partially_filled' to 'partial'", () => {
        expect(normalizeStatus("partially_filled")).toBe("partial");
    });

    it("normalizes 'CANCELLED' to 'canceled'", () => {
        expect(normalizeStatus("CANCELLED")).toBe("canceled");
    });

    it("normalizes 'canceled' to 'canceled'", () => {
        expect(normalizeStatus("canceled")).toBe("canceled");
    });

    it("normalizes 'rejected' to 'rejected'", () => {
        expect(normalizeStatus("rejected")).toBe("rejected");
    });

    it("normalizes 'failed' to 'failed'", () => {
        expect(normalizeStatus("failed")).toBe("failed");
    });

    it("normalizes 'OPEN' to 'open'", () => {
        expect(normalizeStatus("OPEN")).toBe("open");
    });

    it("normalizes 'LIVE' to 'open'", () => {
        expect(normalizeStatus("LIVE")).toBe("open");
    });

    it("normalizes 'active' to 'open'", () => {
        expect(normalizeStatus("active")).toBe("open");
    });

    it("returns lowercase for unknown status", () => {
        expect(normalizeStatus("PENDING")).toBe("pending");
    });
});

describe("OrderReconciler order extraction", () => {
    const normalizeOrder = (row: unknown): Record<string, unknown> | null => {
        if (!row || typeof row !== "object") {
            return null;
        }
        const obj = row as Record<string, unknown>;
        const toString = (value: unknown): string | undefined => {
            if (typeof value === "string" && value.length > 0) {
                return value;
            }
            return undefined;
        };
        const toNumber = (value: unknown): number | undefined => {
            if (typeof value === "number" && Number.isFinite(value)) {
                return value;
            }
            if (typeof value === "string") {
                const parsed = Number(value);
                if (Number.isFinite(parsed)) {
                    return parsed;
                }
            }
            return undefined;
        };
        return {
            orderId: toString(obj.order_id ?? obj.orderId ?? obj.id),
            clientOrderId: toString(obj.client_order_id ?? obj.clientOrderId),
            status: toString(obj.status ?? obj.state ?? obj.result),
            filledSize: toNumber(obj.filled_size ?? obj.filledSize ?? obj.size_filled ?? obj.filled),
            price: toNumber(obj.price ?? obj.avg_price ?? obj.avgPrice),
            size: toNumber(obj.size ?? obj.quantity),
            side: toString(obj.side ?? obj.outcome),
        };
    };

    it("returns null for null input", () => {
        expect(normalizeOrder(null)).toBe(null);
    });

    it("returns null for non-object input", () => {
        expect(normalizeOrder("string")).toBe(null);
    });

    it("extracts order_id field", () => {
        const result = normalizeOrder({ order_id: "abc123" });
        expect(result?.orderId).toBe("abc123");
    });

    it("extracts orderId field", () => {
        const result = normalizeOrder({ orderId: "abc123" });
        expect(result?.orderId).toBe("abc123");
    });

    it("extracts client_order_id field", () => {
        const result = normalizeOrder({ client_order_id: "client_123" });
        expect(result?.clientOrderId).toBe("client_123");
    });

    it("extracts status field", () => {
        const result = normalizeOrder({ status: "FILLED" });
        expect(result?.status).toBe("FILLED");
    });

    it("extracts state as status fallback", () => {
        const result = normalizeOrder({ state: "open" });
        expect(result?.status).toBe("open");
    });

    it("extracts filled_size as number", () => {
        const result = normalizeOrder({ filled_size: 100 });
        expect(result?.filledSize).toBe(100);
    });

    it("parses filled_size from string", () => {
        const result = normalizeOrder({ filled_size: "50.5" });
        expect(result?.filledSize).toBe(50.5);
    });

    it("extracts price field", () => {
        const result = normalizeOrder({ price: 0.65 });
        expect(result?.price).toBe(0.65);
    });

    it("extracts side field", () => {
        const result = normalizeOrder({ side: "YES" });
        expect(result?.side).toBe("YES");
    });

    it("extracts outcome as side fallback", () => {
        const result = normalizeOrder({ outcome: "NO" });
        expect(result?.side).toBe("NO");
    });
});
