"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Check, Image as ImageIcon, Loader2, MapPin, Minus, Plus, Send, ShoppingBag, ShoppingCart, X } from "lucide-react";
import { CatalogItem, ChatMessage, VendorContext } from "@/lib/types";

type CartLine = {
  item: CatalogItem;
  quantity: number;
  optionId?: string;
  optionName?: string;
  variant?: Record<string, unknown>;
  addOns: Record<string, string[]>;
  attendeeNames: string[];
};
type Customer = { name: string; email: string; phone: string; address: string; city: string; state: string; post_code: string; country: string };
type PaymentMethod = { id: string; name?: string; label?: string; available?: boolean };
type DeliveryOption = { name?: string; fee?: number; rate_card_id?: string | number; service_code?: string; id?: string; [key: string]: unknown };
type View = "chat" | "checkout";

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function money(value: number, currency: string) {
  try { return new Intl.NumberFormat(undefined, { style: "currency", currency, maximumFractionDigits: 2 }).format(value); }
  catch { return `${currency} ${value.toFixed(2)}`; }
}

function fullNameParts(name: string) {
  const [first_name, ...rest] = name.trim().split(/\s+/);
  return { first_name, last_name: rest.join(" ") || first_name };
}

function errorText(result: any, fallback: string) {
  return typeof result?.message === "string" ? result.message : fallback;
}

function cleanAssistantText(value: string) {
  return value
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/^\s*\*\s+/gm, "• ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function isCatalogRequest(message: string) {
  const text = message.trim();
  return /^(catalog|menu|events|products|browse items|show items)[?!.,\s]*$/i.test(text)
    || /\b(show|browse|see|view|list)\b.*\b(catalog|menu|events|products|items)\b/i.test(text)
    || /\b(what do you sell|what(?:'s| is) available|what (?:products|items|menu|events) (?:do you have|are available))\b/i.test(text);
}

function isPaymentStatusRequest(message: string) {
  return /\b(i\s+paid|payment\s+(?:status|confirmation|confirmed|made)|confirm\s+(?:my\s+)?payment|check\s+(?:my\s+)?payment|how\s+(?:do|can)\s+i\s+(?:confirm|check|know)|did\s+(?:my\s+)?payment|has\s+(?:my\s+)?payment|verify\s+(?:my\s+)?payment|order\s+(?:status|confirmed)|once\s+i\s+pay)\b/i.test(message);
}

function itemVariants(item: CatalogItem | null | undefined): Array<Record<string, unknown>> {
  const raw: unknown = item?.options?.variants;
  let variants: unknown = raw;
  if (typeof raw === "string") {
    try { variants = JSON.parse(raw); } catch { variants = []; }
  }
  return Array.isArray(variants) ? variants.filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object") : [];
}

function matchingCatalogItems(message: string, catalog: CatalogItem[]) {
  const normalizedMessage = message.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return catalog.filter((item) => {
    const normalizedName = item.name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    return normalizedName.length > 2 && normalizedMessage.includes(normalizedName);
  });
}

export function ChatWidget({ storeId }: { storeId: string }) {
  const [vendor, setVendor] = useState<VendorContext | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [contextError, setContextError] = useState("");
  const [branchLoading, setBranchLoading] = useState(false);
  const [sessionId, setSessionId] = useState("");
  const [view, setView] = useState<View>("chat");
  const [cartVisible, setCartVisible] = useState(false);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [selectedItem, setSelectedItem] = useState<CatalogItem | null>(null);
  const [selectedOptionId, setSelectedOptionId] = useState("");
  const [selectedVariant, setSelectedVariant] = useState<Record<string, unknown> | null>(null);
  const [selectedAddOns, setSelectedAddOns] = useState<Record<string, string[]>>({});
  const [quantity, setQuantity] = useState(1);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethod[]>([]);
  const [paymentMethod, setPaymentMethod] = useState("");
  const [deliveryMethod, setDeliveryMethod] = useState("");
  const [deliveryRateId, setDeliveryRateId] = useState("");
  const [deliveryOptions, setDeliveryOptions] = useState<DeliveryOption[]>([]);
  const [deliveryOptionIndex, setDeliveryOptionIndex] = useState("");
  const [foodOrderKey, setFoodOrderKey] = useState("");
  const [previewPricing, setPreviewPricing] = useState<{ total_before_delivery?: number; platform_fee?: number } | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [customer, setCustomer] = useState<Customer>({ name: "", email: "", phone: "", address: "", city: "", state: "", post_code: "", country: "NG" });
  const [checkoutSessionId, setCheckoutSessionId] = useState("");
  const [checkoutError, setCheckoutError] = useState("");
  const [checkoutLoading, setCheckoutLoading] = useState(false);
  const [latestPaymentReference, setLatestPaymentReference] = useState("");
  const [checkingPaymentReference, setCheckingPaymentReference] = useState("");
  const receiptPollAttempts = useRef(new Map<string, number>());
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const businessType = vendor?.businessType || "";
  const isFood = /food|restaurant/i.test(businessType);
  const isTicket = /ticket/i.test(businessType);
  const cartCount = cart.reduce((sum, line) => sum + line.quantity, 0);
  const catalog = vendor?.catalog || [];

  const loadStoreContext = async (branchId?: string) => {
    const query = branchId ? `?branch_id=${encodeURIComponent(branchId)}` : "";
    const response = await fetch(`/api/webchat/${encodeURIComponent(storeId)}/context${query}`, { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(errorText(result, "Unable to load store"));
    const context = result.data;
    return {
      context,
      vendor: {
        vendorId: context.storeId,
        vendorName: context.storeName,
        businessType: context.businessType,
        logo: context.logo,
        description: context.description,
        currency: context.currency,
        fulfillmentModes: context.fulfillmentModes || [],
        vendorDeliveryRates: context.vendorDeliveryRates || [],
        branchId: context.branchId || null,
        branchName: context.branchName || null,
        branches: Array.isArray(context.branches) ? context.branches : [],
        catalog: Array.isArray(context.catalog) ? context.catalog : [],
      } satisfies VendorContext,
    };
  };
  const catalogPrice = (item: CatalogItem) => {
    const optionPrices = isTicket
      ? item.options?.tickets?.filter((ticket) => ticket.remaining > 0).map((ticket) => Number(ticket.price))
      : isFood
        ? [...(item.options?.portions || []), ...(item.options?.bundles || []), ...(item.options?.servingPrices || []).map((entry) => ({ price: entry.price }))].map((entry) => Number(entry.price))
        : itemVariants(item).map((variant) => Number(variant.price)).filter(Number.isFinite);
    const prices = (optionPrices || []).filter((price) => Number.isFinite(price) && price >= 0);
    if (prices.length) {
      const lowest = Math.min(...prices);
      const highest = Math.max(...prices);
      return lowest === highest ? money(lowest, vendor?.currency || "NGN") : `From ${money(lowest, vendor?.currency || "NGN")}`;
    }
    return Number.isFinite(Number(item.price)) ? money(Number(item.price), vendor?.currency || "NGN") : "View options";
  };
  const subtotal = useMemo(() => cart.reduce((sum, line) => {
    const options = line.item.options;
    let unit = Number(line.variant?.price ?? line.item.price ?? 0);
    if (isFood) {
      const option = [...(options?.portions || []), ...(options?.bundles || []), ...(options?.servingPrices || []).map((s) => ({ id: s.servingType, name: s.servingType, price: s.price }))].find((entry) => entry.id === line.optionId);
      if (option) unit = option.price;
      for (const ids of Object.values(line.addOns)) for (const id of ids) {
        const addon = options?.addOns?.flatMap((g) => g.options).find((entry) => entry.id === id);
        unit += Number(addon?.price || 0);
      }
    } else if (isTicket) {
      unit = Number(options?.tickets?.find((entry) => entry.id === line.optionId)?.price || 0);
    }
    return sum + unit * line.quantity;
  }, 0), [cart, isFood, isTicket]);
  const cartLineTotal = (line: CartLine) => {
    let unit = Number(line.variant?.price ?? line.item.price ?? 0);
    if (isFood) {
      const options = line.item.options;
      const selected = [...(options?.portions || []), ...(options?.bundles || []), ...(options?.servingPrices || []).map((entry) => ({ id: entry.servingType, name: entry.servingType, price: entry.price }))].find((entry) => entry.id === line.optionId);
      if (selected) unit = Number(selected.price || 0);
      for (const ids of Object.values(line.addOns)) for (const id of ids) {
        const addOn = options?.addOns?.flatMap((group) => group.options).find((entry) => entry.id === id);
        unit += Number(addOn?.price || 0);
      }
    } else if (isTicket) {
      unit = Number(line.item.options?.tickets?.find((entry) => entry.id === line.optionId)?.price || 0);
    }
    return unit * line.quantity;
  };

  const showCatalog = () => {
    if (!vendor) return;
    setView("chat");
    const availableItems = catalog.filter((item) => !isTicket || (item.options?.tickets || []).some((ticket) => ticket.remaining > 0));
    setMessages((previous) => [...previous, {
      id: `catalog-${Date.now()}`, role: "assistant",
      content: availableItems.length ? `Here’s what ${vendor.vendorName} currently has available. Choose an item to add it to your order.` : "There are no items available in the store right now.",
      timestamp: Date.now(), vendorId: vendor.vendorId, catalogItems: availableItems,
    }]);
  };

  const showCart = () => {
    if (!vendor) return;
    setView("chat");
    setCartVisible(true);
    if (!cart.length) {
      setMessages((previous) => [...previous, { id: `cart-${Date.now()}`, role: "assistant", content: "Your order is empty. Browse the catalog to choose something.", timestamp: Date.now(), vendorId: vendor.vendorId, actions: [{ id: "catalog", label: "Browse catalog" }] }]);
      return;
    }
    setMessages((previous) => [...previous, { id: `cart-${Date.now()}`, role: "assistant", content: `Review your order below. Items subtotal: ${money(subtotal, vendor.currency)}. Delivery and applicable fees are confirmed at checkout.`, timestamp: Date.now(), vendorId: vendor.vendorId }]);
  };

  useEffect(() => { messagesEndRef.current?.scrollIntoView({ behavior: "smooth" }); }, [messages, view, selectedItem, cartVisible]);

  useEffect(() => {
    if (!storeId) { setContextError("This chat link is missing its store reference."); return; }
    const key = `swiftree-webchat-session:${storeId}`;
    const existing = sessionStorage.getItem(key);
    const current = existing || crypto.randomUUID();
    if (!existing) sessionStorage.setItem(key, current);
    setSessionId(current);
  }, [storeId]);

  useEffect(() => {
    if (!storeId || !sessionId) return;
    let active = true;
    loadStoreContext()
      .then(({ context, vendor: resolved }) => {
        if (!active) return;
        setVendor(resolved);
        setCustomer((current) => ({ ...current, country: context.country || "NG" }));
        setMessages([{ id: "welcome", role: "assistant", content: `Hello! Welcome to ${resolved.vendorName}. Ask me about products or the store, say “catalog” to browse, and complete your order right here in the chat.`, timestamp: Date.now(), vendorId: resolved.vendorId, actions: [{ id: "catalog", label: "Browse items" }] }]);
        void fetch(`/api/webchat/${encodeURIComponent(storeId)}/events`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sessionId }) });
      })
      .catch((reason: unknown) => active && setContextError(reason instanceof Error ? reason.message : "Unable to load this store"));
    return () => { active = false; };
  }, [storeId, sessionId]);

  const handleBranchChange = async (branchId: string) => {
    if (!vendor || branchId === vendor.branchId || branchLoading) return;
    if (cart.length && !window.confirm("Changing branch clears your current order because prices and availability can differ by location. Continue?")) return;
    setBranchLoading(true);
    setContextError("");
    try {
      const { context, vendor: resolved } = await loadStoreContext(branchId);
      setVendor(resolved);
      setCart([]);
      setCartVisible(false);
      setSelectedItem(null);
      setSelectedOptionId("");
      setSelectedVariant(null);
      setSelectedAddOns({});
      resetCheckoutForCartChange();
      setCustomer((current) => ({ ...current, country: context.country || "NG" }));
      setMessages((previous) => [...previous, {
        id: `branch-${Date.now()}`,
        role: "assistant",
        content: `You’re now viewing ${resolved.branchName || "this branch"}. Its products, prices, and availability are shown in the catalog.`,
        timestamp: Date.now(),
        vendorId: resolved.vendorId,
      }]);
    } catch (reason) {
      setContextError(reason instanceof Error ? reason.message : "Unable to load this branch");
    } finally {
      setBranchLoading(false);
    }
  };

  const checkPaymentStatus = async (reference: string, messageId?: string, automaticReceiptPoll = false) => {
    if (!reference || !vendor || checkingPaymentReference) return;
    const linkedMessageId = messageId || [...messages].reverse().find((entry) => entry.paymentReference === reference)?.id;
    setCheckingPaymentReference(reference);
    try {
      const response = await fetch(`/api/webchat/${encodeURIComponent(storeId)}/payment-status`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reference }),
        cache: "no-store",
      });
      const result = await response.json();
      if (!response.ok || result.status !== "success") throw new Error(errorText(result, "Unable to check payment status"));
      const data = result.data || {};
      const rawStatus = String(data.payment_status || "pending").toLowerCase();
      const paymentStatus = data.verified && data.fulfillment_status === "cancelled" ? "needs_support" : data.verified ? "confirmed" : ["failed", "abandoned", "cancelled"].includes(rawStatus) ? "failed" : "pending";
      const receiptUrl = typeof data.receipt_url === "string" ? data.receipt_url : undefined;
      const receiptPending = Boolean(data.receipt_pending);
      if (linkedMessageId) setMessages((previous) => previous.map((entry) => entry.id === linkedMessageId ? { ...entry, paymentStatus, ...(receiptUrl ? { receiptUrl } : {}), receiptPending } : entry));
      if (receiptUrl || !receiptPending) receiptPollAttempts.current.delete(reference);
      else if (receiptPending) {
        const attempts = receiptPollAttempts.current.get(reference) || 0;
        if (attempts < 6) {
          receiptPollAttempts.current.set(reference, attempts + 1);
          window.setTimeout(() => void checkPaymentStatus(reference, linkedMessageId, true), 2000);
        }
      }
      const reply = paymentStatus === "confirmed"
        ? `Payment confirmed${data.order_number ? ` for order ${data.order_number}` : ""}.${receiptPending ? " Your receipt is being prepared and will appear here shortly." : " The store can now process your order."}`
        : paymentStatus === "needs_support"
          ? "The payment provider confirms that your payment was received, but this ticket order is no longer active. Please contact the store with your payment reference so they can resolve it. Do not pay again."
        : paymentStatus === "failed"
          ? "The payment provider reports that this payment was not completed. Contact the store before trying again if you believe you were charged."
          : "I haven’t received payment confirmation from the provider yet. If you just paid, wait a moment and check again. Please don’t pay a second time while this is pending.";
      if (!automaticReceiptPoll) setMessages((previous) => [...previous, { id: `payment-status-${Date.now()}`, role: "assistant", content: reply, timestamp: Date.now(), vendorId: vendor.vendorId }]);
    } catch (reason) {
      setMessages((previous) => [...previous, { id: `payment-status-error-${Date.now()}`, role: "assistant", content: reason instanceof Error ? reason.message : "Could not check payment status. Please try again.", timestamp: Date.now(), vendorId: vendor.vendorId }]);
    } finally { setCheckingPaymentReference(""); }
  };

  const handleSend = async () => {
    const message = input.trim();
    if (!message || !vendor || loading) return;
    setMessages((prev) => [...prev, { id: Date.now().toString(), role: "user", content: message, timestamp: Date.now(), vendorId: vendor.vendorId }]);
    setInput(""); setLoading(true);
    try {
      if (isCatalogRequest(message)) {
        showCatalog();
        return;
      }
      if (isPaymentStatusRequest(message)) {
        if (latestPaymentReference) await checkPaymentStatus(latestPaymentReference);
        else setMessages((previous) => [...previous, { id: `payment-status-missing-${Date.now()}`, role: "assistant", content: "I can check the latest payment made in this chat, but I don’t have a payment reference here yet. Use the payment-status button on your order message, or contact the store with your payment receipt.", timestamp: Date.now(), vendorId: vendor.vendorId }]);
        return;
      }
      if (/^(cart|show cart|view cart|order summary)$/i.test(message)) { showCart(); return; }
      if (/^(i want to order|start ordering|order now)$/i.test(message)) { cart.length ? showCart() : showCatalog(); return; }
      if (/^(checkout|place order|pay)$/i.test(message) && cart.length) { await beginCheckout(); return; }
      const history = messages.map(({ role, content }) => ({ role, content }));
      const res = await fetch(`/api/webchat/${encodeURIComponent(storeId)}/messages`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message, sessionId, history, ...(vendor.branchId ? { branch_id: vendor.branchId } : {}) }) });
      const data = await res.json();
      if (!res.ok) throw new Error(errorText(data, "The assistant is temporarily unavailable."));
      const relatedItems = matchingCatalogItems(message, catalog).filter((item) => !isTicket || (item.options?.tickets || []).some((ticket) => ticket.remaining > 0));
      setMessages((prev) => [...prev, { id: (Date.now() + 1).toString(), role: "assistant", content: cleanAssistantText(data.data?.reply || "Sorry, I could not process your request."), timestamp: Date.now() + 1, vendorId: vendor.vendorId, sources: Array.isArray(data.data?.sources) ? data.data.sources : [], ...(relatedItems.length ? { catalogItems: relatedItems } : {}) }]);
    } catch (reason) {
      setMessages((prev) => [...prev, { id: (Date.now() + 1).toString(), role: "assistant", content: reason instanceof Error ? reason.message : "Sorry, I'm having trouble connecting. Please try again.", timestamp: Date.now() + 1, vendorId: vendor.vendorId }]);
    } finally { setLoading(false); }
  };

  const openItem = (item: CatalogItem) => {
    setSelectedItem(item); setSelectedAddOns({}); setQuantity(1);
    const variants = itemVariants(item);
    setSelectedVariant(variants[0] || null);
    const options = item.options;
    const first = isTicket ? options?.tickets?.find((ticket) => ticket.remaining > 0)?.id
      : isFood ? options?.portions?.[0]?.id || options?.bundles?.[0]?.id || options?.servingPrices?.[0]?.servingType
      : "";
    setSelectedOptionId(first || "");
  };

  const addSelectedItem = () => {
    if (!selectedItem) return;
    const options = selectedItem.options;
    const hasChoice = (isFood && Boolean(options?.portions?.length || options?.bundles?.length || options?.servingPrices?.length)) || (isTicket && Boolean(options?.tickets?.length));
    if (hasChoice && !selectedOptionId) return;
    if (!isFood && !isTicket && itemVariants(selectedItem).length && !selectedVariant) return;
    if (isTicket && Number(options?.tickets?.find((ticket) => ticket.id === selectedOptionId)?.remaining || 0) < quantity) return;
    const attendeeNames = isTicket ? Array.from({ length: quantity }, () => "") : [];
    const productName = selectedItem.name;
    const optionName = isTicket ? options?.tickets?.find((ticket) => ticket.id === selectedOptionId)?.name
      : isFood ? [...(options?.portions || []), ...(options?.bundles || []), ...(options?.servingPrices || []).map((entry) => ({ id: entry.servingType, name: entry.servingType, price: entry.price }))].find((entry) => entry.id === selectedOptionId)?.name
      : selectedVariant ? Object.entries(selectedVariant).filter(([key, value]) => key !== "price" && value != null && typeof value !== "object").map(([, value]) => String(value)).join(" / ") : "";
    setCart((previous) => [...previous, { item: selectedItem, quantity, optionId: selectedOptionId || undefined, optionName, variant: selectedVariant || undefined, addOns: selectedAddOns, attendeeNames }]);
    resetCheckoutForCartChange();
    setSelectedItem(null);
    setMessages((previous) => [...previous, { id: `added-${Date.now()}`, role: "assistant", content: `Added ${quantity} × ${productName}${optionName ? ` (${optionName})` : ""} to your order.`, timestamp: Date.now(), vendorId: vendor?.vendorId || storeId, actions: [{ id: "catalog", label: "Add more items" }, { id: "cart", label: "Review order" }, { id: "checkout", label: "Checkout" }] }]);
  };

  const resetCheckoutForCartChange = () => {
    setCheckoutSessionId(""); setCheckoutError(""); setPreviewPricing(null); setDeliveryOptions([]); setDeliveryOptionIndex(""); setFoodOrderKey(""); setDeliveryRateId(""); setView("chat");
  };
  const updateQuantity = (index: number, value: number) => { resetCheckoutForCartChange(); setCart((previous) => previous.map((line, i) => i === index ? { ...line, quantity: Math.max(1, Math.min(20, value)), attendeeNames: isTicket ? Array.from({ length: Math.max(1, Math.min(20, value)) }, (_, n) => line.attendeeNames[n] || "") : line.attendeeNames } : line)); };
  const updateCustomer = (field: keyof Customer, value: string) => setCustomer((previous) => ({ ...previous, [field]: value }));
  const needsCheckoutPreview = !isTicket && Boolean(deliveryMethod);
  const needsCourierQuote = needsCheckoutPreview && !["vendor", "pickup"].includes(deliveryMethod);
  const selectedDeliveryOption = deliveryOptionIndex === "" ? null : deliveryOptions[Number(deliveryOptionIndex)] || null;
  const selectedManualRate = vendor?.vendorDeliveryRates.find((rate) => rate.id === deliveryRateId);
  const deliveryFeeEstimate = needsCourierQuote ? Number(selectedDeliveryOption?.fee || 0) : deliveryMethod === "vendor" ? Number(selectedManualRate?.rate || 0) : 0;

  const getDeliveryQuote = async () => {
    if (!vendor || !customer.name || !customer.email || !customer.phone || !customer.address || !customer.city || !customer.state || !customer.post_code) {
      setCheckoutError("Enter your contact and complete delivery address before requesting a quote."); return;
    }
    setQuoteLoading(true); setCheckoutError(""); setDeliveryOptions([]); setDeliveryOptionIndex(""); setFoodOrderKey(""); setPreviewPricing(null);
    try {
      const items = isFood ? cart.map((line) => {
        const options = line.item.options;
        const portion = options?.portions?.find((entry) => entry.id === line.optionId);
        const bundle = options?.bundles?.find((entry) => entry.id === line.optionId);
        const serving = options?.servingPrices?.find((entry) => entry.servingType === line.optionId);
        const addons = (options?.addOns || []).flatMap((group) => {
          const selected = line.addOns[group.name] || [];
          return selected.length ? [{ uid: group.id, addOnGroupOption: selected.map((uid) => ({ uid, quantity: 1 })) }] : [];
        });
        return { product_id: line.item.id, name: line.item.name, weight: 0, ...(portion ? { portion: [{ uid: portion.id, quantity: line.quantity }] } : {}), ...(bundle ? { bundleConfig: { uid: bundle.id, quantity: line.quantity } } : {}), ...(serving ? { servingType: serving.servingType, quantity_customizable: line.quantity } : {}), ...(addons.length ? { addOnGroup: addons } : {}) };
      }) : cart.map((line) => ({ product_id: line.item.id, name: line.item.name, price: Number(line.variant?.price ?? line.item.price ?? 0), quantity: line.quantity, weight: Number(line.item.weight || 0), ...(line.variant ? { variant: line.variant } : {}) }));
      const payload = { store_id: storeId, ...(vendor.branchId ? { branch_id: vendor.branchId } : {}), items, total_amount: Math.max(1, subtotal), total_items: cartCount, payment_method: paymentMethod || "paystack", delivery_method: deliveryMethod, customer_info: { ...customer, name: customer.name.trim() }, notes: "WebChat order" };
      const action = isFood ? "food-quote" : "retail-quote";
      const response = await fetch(`/api/webchat/${encodeURIComponent(storeId)}/${action}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const result = await response.json();
      if (!response.ok || result.status !== "success") throw new Error(errorText(result, "Could not get delivery quote"));
      const data = result.data || {};
      setPreviewPricing(data.pricing || null);
      const raw = Array.isArray(data.quote) ? data.quote : data.quote ? [data.quote] : [];
      const options = raw.map((option: any) => typeof option === "number" ? { fee: option } : option).filter((option: DeliveryOption) => Number.isFinite(Number(option.fee)));
      if (needsCourierQuote && !options.length) throw new Error("No delivery quote was returned for this address.");
      setDeliveryOptions(options);
      setDeliveryOptionIndex(options.length ? "0" : "");
      setFoodOrderKey(String(data.orderKey || ""));
    } catch (reason) { setCheckoutError(reason instanceof Error ? reason.message : "Could not get delivery quote"); }
    finally { setQuoteLoading(false); }
  };

  const beginCheckout = async () => {
    if (!cart.length) {
      setMessages((previous) => [...previous, { id: `checkout-empty-${Date.now()}`, role: "assistant", content: "Add an item to your order before checkout.", timestamp: Date.now(), vendorId: vendor?.vendorId || storeId, actions: [{ id: "catalog", label: "Browse catalog" }] }]);
      return;
    }
    setCheckoutError(""); setCheckoutLoading(true);
    try {
      let methods: PaymentMethod[] = [];
      const needsPayment = !isTicket || cart.some((line) => Number(line.item.options?.tickets?.find((ticket) => ticket.id === line.optionId)?.price || 0) > 0);
      if (needsPayment) {
        const response = await fetch(`/api/webchat/${encodeURIComponent(storeId)}/payment-methods`, { cache: "no-store" });
        const result = await response.json();
        if (!response.ok) throw new Error(errorText(result, "Unable to load payment methods"));
        methods = Array.isArray(result.data) ? result.data : result.data?.methods || [];
      }
      const id = checkoutSessionId || crypto.randomUUID(); setCheckoutSessionId(id);
      const eventResponse = await fetch(`/api/webchat/${encodeURIComponent(storeId)}/events`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sessionId, event: "checkout.started", checkoutSessionId: id }) });
      if (!eventResponse.ok) throw new Error("Could not start checkout tracking. Please try again.");
      setPaymentMethods(methods.filter((method) => method.available !== false));
      setPaymentMethod(methods.find((method) => method.available !== false)?.id || "");
      const modes = vendor?.fulfillmentModes || [];
      const firstDelivery = modes.find((mode) => ["vendor", "pickup", "gig", "sendbox", "relay"].includes(mode)) || "vendor";
      setDeliveryMethod(firstDelivery);
      setDeliveryRateId(""); setDeliveryOptions([]); setDeliveryOptionIndex(""); setFoodOrderKey("");
      setCartVisible(false);
      setView("checkout");
      setMessages((previous) => [...previous, { id: `checkout-${Date.now()}`, role: "assistant", content: "Let’s complete your order here. Add your details below, choose delivery or pickup, then select one of this store’s enabled payment methods to get its secure payment link.", timestamp: Date.now(), vendorId: vendor?.vendorId || storeId }]);
    } catch (reason) { setCheckoutError(reason instanceof Error ? reason.message : "Unable to start checkout"); }
    finally { setCheckoutLoading(false); }
  };

  const placeOrder = async () => {
    if (!vendor || !cart.length || checkoutLoading) return;
    setCheckoutError("");
    if (!customer.name.trim() || !customer.email.trim() || !customer.phone.trim()) { setCheckoutError("Enter your name, email, and phone number."); return; }
    if (!isTicket && (!customer.address.trim() || !customer.city.trim() || !customer.state.trim() || !customer.post_code.trim())) { setCheckoutError("Enter your complete delivery address."); return; }
    const requiresPayment = !isTicket || cart.some((line) => Number(line.item.options?.tickets?.find((ticket) => ticket.id === line.optionId)?.price || 0) > 0);
    if (requiresPayment && !paymentMethod) { setCheckoutError("No payment method is currently available for this store."); return; }
    if (!checkoutSessionId) { setCheckoutError("Checkout session expired. Start checkout again."); return; }

    setCheckoutLoading(true);
    try {
      let action: string; let payload: Record<string, any>;
      if (isTicket) {
        const [first_name, ...rest] = customer.name.trim().split(/\s+/);
        const tickets = cart.map((line) => {
          const ticket = line.item.options?.tickets?.find((entry) => entry.id === line.optionId);
          if (!ticket) throw new Error("Choose a valid ticket type for every event.");
          const attendees = line.attendeeNames.map((name) => fullNameParts(name));
          if (attendees.some((entry, i) => !line.attendeeNames[i].trim())) throw new Error("Enter the full name for each ticket attendee.");
          return { ticket_type_id: ticket.id, attendees };
        });
        if (cart.some((line) => line.item.id !== cart[0].item.id)) throw new Error("Tickets from separate events must be checked out separately.");
        payload = { store_id: storeId, event_id: cart[0].item.id, idempotency_key: crypto.randomUUID(), checkout_session_id: checkoutSessionId, ...(paymentMethod ? { payment_method: paymentMethod } : {}), customer: { first_name: first_name || "", last_name: rest.join(" ") || first_name || "", email: customer.email, whatsapp: customer.phone }, tickets };
        action = "ticket-order";
      } else {
        const customerInfo = { ...customer, name: customer.name.trim() };
        const quoteFields = previewPricing ? {
          ...(foodOrderKey ? { orderKey: foodOrderKey } : {}),
          ...(needsCourierQuote && selectedDeliveryOption?.rate_card_id != null ? { rate_card_id: selectedDeliveryOption.rate_card_id } : {}),
        } : {};
        if (isFood) {
          const items = cart.map((line) => {
            const item = line.item; const options = item.options;
            const portion = options?.portions?.find((entry) => entry.id === line.optionId);
            const bundle = options?.bundles?.find((entry) => entry.id === line.optionId);
            const serving = options?.servingPrices?.find((entry) => entry.servingType === line.optionId);
            const addOnGroup = (options?.addOns || []).flatMap((group) => {
              const selected = line.addOns[group.name] || [];
              return selected.length ? [{ uid: group.id, addOnGroupOption: selected.map((uid) => ({ uid, quantity: 1 })) }] : [];
            });
            return { product_id: item.id, name: item.name, weight: 0, ...(item.image ? { image: item.image } : {}), ...(portion ? { portion: [{ uid: portion.id, quantity: line.quantity }] } : {}), ...(bundle ? { bundleConfig: { uid: bundle.id, quantity: line.quantity } } : {}), ...(serving ? { servingType: serving.servingType, quantity_customizable: line.quantity } : {}), ...(addOnGroup.length ? { addOnGroup } : {}) };
          });
          payload = { store_id: storeId, ...(vendor.branchId ? { branch_id: vendor.branchId } : {}), items, total_amount: Math.max(1, subtotal), total_items: cartCount, payment_method: paymentMethod, delivery_method: deliveryMethod || "vendor", customer_info: customerInfo, notes: "WebChat order", checkout_session_id: checkoutSessionId, ...quoteFields, ...(deliveryRateId ? { delivery_rate: vendor.vendorDeliveryRates.find((rate) => rate.id === deliveryRateId) ? { id: deliveryRateId, location: vendor.vendorDeliveryRates.find((rate) => rate.id === deliveryRateId)!.location, fee: vendor.vendorDeliveryRates.find((rate) => rate.id === deliveryRateId)!.rate } : undefined } : {}) };
          action = "food-order";
        } else {
          const items = cart.map((line) => ({ product_id: line.item.id, name: line.item.name, price: Number(line.variant?.price ?? line.item.price ?? 0), quantity: line.quantity, weight: Number(line.item.weight || 0), ...(line.item.image ? { image: line.item.image } : {}), ...(line.variant ? { variant: line.variant } : {}) }));
          payload = { store_id: storeId, ...(vendor.branchId ? { branch_id: vendor.branchId } : {}), items, total_amount: Math.max(1, subtotal), total_items: cartCount, payment_method: paymentMethod, delivery_method: deliveryMethod || "vendor", customer_info: customerInfo, notes: "WebChat order", checkout_session_id: checkoutSessionId, ...quoteFields, ...(deliveryRateId ? { delivery_rate: vendor.vendorDeliveryRates.find((rate) => rate.id === deliveryRateId) ? { id: deliveryRateId, location: vendor.vendorDeliveryRates.find((rate) => rate.id === deliveryRateId)!.location, fee: vendor.vendorDeliveryRates.find((rate) => rate.id === deliveryRateId)!.rate } : undefined } : {}) };
          action = "retail-order";
        }
      }

      const response = await fetch(`/api/webchat/${encodeURIComponent(storeId)}/${action}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const result = await response.json();
      if (!response.ok || result.status !== "success") throw new Error(errorText(result, "Order could not be created"));
      const data = result.data || {};
      const paymentUrl = data.payment?.authorization_url || data.transaction?.meta_data?.authorization_url || data.payment_url || data.authorization_url;
      const order = data.order || data;
      const paymentReference = String(data.payment?.reference || data.transaction?.reference || data.reference || order.payment_reference || "");
      const noPaymentDue = Number(order.order_total ?? order.total_amount ?? data.total_amount ?? 0) === 0 || order.payment_status === "free";
      const orderLabel = order.order_number ? ` ${order.order_number}` : "";
      const message = paymentUrl
        ? `Your order${orderLabel} is ready. Continue to ${paymentMethods.find((method) => method.id === paymentMethod)?.name || paymentMethod} to pay securely. Your order is not confirmed as paid until the provider verifies payment.`
        : noPaymentDue
          ? `Your order${orderLabel} has been placed. No payment is due.`
          : `Your order${orderLabel} was created, but the payment provider did not return a checkout link. Please contact the store before retrying so you do not create a duplicate order.`;
      const orderMessageId = `order-${Date.now()}`;
      setLatestPaymentReference(paymentUrl ? paymentReference : "");
      setMessages((previous) => [...previous, { id: orderMessageId, role: "assistant", content: message, timestamp: Date.now(), vendorId: vendor.vendorId, ...(paymentUrl ? { paymentUrl, paymentProvider: paymentMethods.find((method) => method.id === paymentMethod)?.name || paymentMethod } : {}), ...(paymentUrl && paymentReference ? { paymentReference, paymentStatus: "pending" as const } : {}), actions: [{ id: "catalog", label: "Browse more items" }] }]);
      setCart([]); setCartVisible(false); setCheckoutSessionId(""); setView("chat");
    } catch (reason) { setCheckoutError(reason instanceof Error ? reason.message : "Order could not be created. Check the details and try again."); }
    finally { setCheckoutLoading(false); }
  };

  const goToCheckout = () => { void beginCheckout(); };
  const ticketNeedsPayment = cart.some((line) => Number(line.item.options?.tickets?.find((ticket) => ticket.id === line.optionId)?.price || 0) > 0);
  const formFields: Array<{ key: keyof Customer; label: string; type?: string; required?: boolean }> = [
    { key: "name", label: "Full name", required: true }, { key: "email", label: "Email", type: "email", required: true },
    { key: "phone", label: "WhatsApp / phone", type: "tel", required: true },
    ...(!isTicket ? [{ key: "address" as const, label: "Street address", required: true }, { key: "city" as const, label: "City", required: true }, { key: "state" as const, label: "State / region", required: true }, { key: "post_code" as const, label: "Postcode", required: true }, { key: "country" as const, label: "Country", required: true }] : []),
  ];

  const cartContents = (compact = false) => (
    <>
      {cart.length ? <>
        <div className="space-y-3">
          {cart.map((line, index) => <div key={`${line.item.id}-${index}`} className="flex gap-3 border-b border-gray-100 pb-3 last:border-0">
            {line.item.image ? <img src={line.item.image} alt="" className="h-14 w-14 shrink-0 rounded-lg object-cover" /> : <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg bg-gray-100 text-gray-400"><ImageIcon size={18} /></div>}
            <div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold text-gray-900">{line.item.name}</p><p className="mt-0.5 truncate text-xs text-gray-500">{line.optionName || "Standard option"}</p><p className="mt-1 text-sm font-medium text-gray-800">{money(cartLineTotal(line), vendor?.currency || "NGN")}</p></div>
            <div className="flex h-8 shrink-0 items-center rounded-md border border-gray-200"><button onClick={() => updateQuantity(index, line.quantity - 1)} aria-label="Decrease quantity" className="grid h-8 w-8 place-items-center text-gray-600 hover:bg-gray-50"><Minus size={14} /></button><span className="w-6 text-center text-xs font-semibold">{line.quantity}</span><button onClick={() => updateQuantity(index, line.quantity + 1)} aria-label="Increase quantity" className="grid h-8 w-8 place-items-center text-gray-600 hover:bg-gray-50"><Plus size={14} /></button></div>
            <button onClick={() => { resetCheckoutForCartChange(); setCart((previous) => previous.filter((_, i) => i !== index)); }} title="Remove item" aria-label="Remove item" className="grid h-8 w-8 shrink-0 place-items-center text-gray-400 hover:text-red-600"><X size={16} /></button>
          </div>)}
        </div>
        <div className="mt-4 flex items-center justify-between border-t border-gray-200 pt-4 text-sm"><span className="text-gray-600">Subtotal</span><span className="text-base font-bold tabular-nums text-gray-900">{money(subtotal, vendor?.currency || "NGN")}</span></div>
        <p className="mt-1 text-xs text-gray-500">Delivery and any applicable fees are calculated at checkout.</p>
        <div className="mt-4 grid grid-cols-2 gap-2"><button onClick={() => { setCartVisible(false); showCatalog(); }} className="min-h-11 rounded-lg border border-gray-300 px-3 text-sm font-semibold text-gray-700 hover:bg-gray-50">Add items</button><button disabled={checkoutLoading} onClick={goToCheckout} className="min-h-11 rounded-lg bg-primary px-3 text-sm font-semibold text-primary-foreground hover:brightness-95 disabled:opacity-60">{checkoutLoading ? "Preparing…" : "Checkout"}</button></div>
      </> : <div className="flex min-h-52 flex-col items-center justify-center text-center"><span className="grid h-12 w-12 place-items-center rounded-full bg-gray-100 text-gray-500"><ShoppingBag size={21} /></span><p className="mt-3 text-sm font-semibold text-gray-900">Your order is empty</p><p className="mt-1 text-xs text-gray-500">Add something from the store to get started.</p><button onClick={() => { setCartVisible(false); showCatalog(); }} className="mt-4 rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground">Browse items</button></div>}
      {compact && cart.length > 0 && <button onClick={() => setCartVisible(false)} aria-label="Close order panel" className="absolute right-4 top-4 grid h-9 w-9 place-items-center rounded-lg text-gray-500 hover:bg-gray-100"><X size={19} /></button>}
    </>
  );

  return (
    <div className="flex h-[100dvh] min-h-0 w-full flex-col bg-[#f4f6f5] text-gray-900">
      <header className="z-10 flex min-h-[72px] items-center justify-between border-b border-gray-200 bg-white px-4 sm:px-7">
        <div className="flex min-w-0 items-center gap-3">
          {vendor?.logo ? <img src={vendor.logo} alt={`${vendor.vendorName || "Store"} logo`} className="h-11 w-11 shrink-0 rounded-full border border-gray-100 object-cover" /> : <div className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-green-50 text-base font-bold text-green-700">{vendor?.vendorName?.slice(0, 1).toUpperCase() || "S"}</div>}
          <div className="min-w-0"><h1 className="truncate text-sm font-bold text-gray-950 sm:text-base">{vendor?.vendorName || "Swiftree Store"}</h1><p className="mt-0.5 flex items-center gap-1.5 text-xs text-gray-500"><span className="h-2 w-2 rounded-full bg-green-500" />Shopping assistant{businessType ? ` · ${businessType}` : ""}</p></div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-3">
          {vendor && vendor.branches.length > 1 && <label className="flex max-w-[145px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-2 sm:max-w-none"><MapPin size={15} className="shrink-0 text-gray-500" /><span className="sr-only">Select store branch</span><select aria-label="Select store branch" value={vendor.branchId || ""} disabled={branchLoading} onChange={(event) => void handleBranchChange(event.target.value)} className="h-10 min-w-0 max-w-full bg-transparent text-xs font-medium text-gray-700 outline-none disabled:opacity-60 sm:text-sm">{vendor.branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}{branch.isDefaultOnline ? " (Default)" : ""}</option>)}</select></label>}
          <button onClick={showCatalog} aria-label="Browse store items" title="Browse items" className="grid h-10 w-10 place-items-center rounded-lg text-gray-600 hover:bg-gray-100"><ShoppingBag size={19} /></button>
          <button onClick={showCart} aria-label={`Review order, ${cartCount} items`} title="Your order" className="relative grid h-10 w-10 place-items-center rounded-lg text-gray-700 hover:bg-gray-100"><ShoppingCart size={19} />{cartCount > 0 && <span className="absolute right-0 top-0 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-primary px-1 text-[10px] font-bold text-white">{cartCount}</span>}</button>
        </div>
      </header>

      {contextError && <div role="alert" className="mx-auto mt-4 w-[min(100%-2rem,1100px)] rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{contextError}</div>}

      <div className="mx-auto flex min-h-0 w-full max-w-[1440px] flex-1 gap-5 px-0 py-0 sm:px-5 sm:py-5 lg:px-7">
        <section className={`min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white sm:rounded-xl sm:border sm:border-gray-200 sm:shadow-sm ${view === "checkout" ? "hidden" : "flex"}`}>
          <div className="flex min-h-0 flex-1 flex-col">
            <main className="flex-1 overflow-y-auto px-4 py-5 sm:px-6 sm:py-6">
              <div className="mx-auto max-w-3xl space-y-5">
                {vendor?.branchName && <div className="flex items-center gap-2 text-xs text-gray-500"><MapPin size={14} />Ordering from {vendor.branchName}</div>}
                {messages.map((msg) => <div key={msg.id} className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}>
                  {msg.role === "assistant" && <div className="mr-2 mt-1 grid h-8 w-8 shrink-0 place-items-center overflow-hidden rounded-full bg-green-50 text-xs font-bold text-green-700">{vendor?.logo ? <img src={vendor.logo} alt="" className="h-full w-full object-cover" /> : vendor?.vendorName?.slice(0, 1).toUpperCase() || "S"}</div>}
                  <div className={`${msg.catalogItems?.length ? "w-full max-w-full" : "max-w-[88%] sm:max-w-[78%]"} min-w-0`}>
                    {msg.content !== "[image]" && msg.content && <div className={`whitespace-pre-wrap rounded-2xl px-4 py-3 text-sm leading-6 ${msg.role === "user" ? "rounded-br-md bg-[#e7f7eb] text-gray-900" : "rounded-bl-md bg-[#f3f5f4] text-gray-800"}`}>{msg.content}</div>}
                    {msg.catalogItems?.length ? <div className="mt-3 grid w-full grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">{msg.catalogItems.map((item) => <article key={item.id} className="group overflow-hidden rounded-xl border border-gray-200 bg-white transition-shadow hover:shadow-md">
                      {item.image ? <img src={item.image} alt={item.name} loading="lazy" className="h-40 w-full bg-gray-100 object-cover" /> : <div className="grid h-40 place-items-center bg-gray-100 text-gray-400"><ImageIcon size={28} aria-hidden="true" /></div>}
                      <div className="p-3.5"><h3 className="line-clamp-1 text-sm font-semibold text-gray-900">{item.name}</h3>{item.description && <p className="mt-1.5 line-clamp-2 min-h-9 text-xs leading-4 text-gray-500">{item.description}</p>}<div className="mt-3 flex items-center justify-between gap-2"><p className="text-sm font-bold tabular-nums text-gray-900">{catalogPrice(item)}</p><button onClick={() => { openItem(item); setCartVisible(false); }} className="min-h-9 rounded-lg bg-primary px-3 text-xs font-semibold text-primary-foreground hover:brightness-95">{isTicket ? "Choose" : isFood || itemVariants(item).length ? "Options" : "Add"}</button></div></div>
                    </article>)}</div> : null}
                    {msg.sources?.length ? <div className="mt-3 rounded-xl border border-gray-200 bg-white p-3"><p className="mb-2 text-xs font-semibold text-gray-600">Sources</p><ul className="space-y-1.5">{msg.sources.map((source) => <li key={source.url}><a href={source.url} target="_blank" rel="noreferrer" className="text-xs font-medium text-green-700 underline underline-offset-2">{source.title}</a></li>)}</ul></div> : null}
                    {msg.paymentUrl && <a href={msg.paymentUrl} target="_blank" rel="noreferrer" className="mt-3 flex min-h-12 items-center justify-center rounded-xl bg-primary px-4 py-3 text-sm font-semibold text-primary-foreground hover:brightness-95">Pay securely with {msg.paymentProvider || "payment provider"}</a>}
                    {msg.paymentReference && <button type="button" onClick={() => void checkPaymentStatus(msg.paymentReference!, msg.id)} disabled={checkingPaymentReference === msg.paymentReference || (msg.paymentStatus === "confirmed" && !msg.receiptPending) || msg.paymentStatus === "needs_support"} className="mt-2 flex min-h-12 w-full items-center justify-center rounded-xl border border-gray-300 bg-white px-4 py-3 text-sm font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-60">{checkingPaymentReference === msg.paymentReference ? "Checking payment…" : msg.paymentStatus === "confirmed" ? msg.receiptPending ? "Refresh receipt" : <><Check size={17} className="mr-2 text-green-700" />Payment confirmed</> : msg.paymentStatus === "needs_support" ? "Payment received · Contact store" : "I’ve paid · Check payment status"}</button>}
                    {msg.receiptUrl && <a href={msg.receiptUrl} target="_blank" rel="noreferrer" className="mt-2 flex min-h-12 items-center justify-center rounded-xl bg-gray-900 px-4 py-3 text-sm font-semibold text-white hover:bg-gray-800">Download receipt (PDF)</a>}
                    {msg.receiptPending && !msg.receiptUrl && <p className="mt-2 text-xs text-gray-500">Preparing your receipt…</p>}
                    {msg.actions?.length ? <div className="mt-3 flex flex-wrap gap-2">{msg.actions.map((action) => <button key={action.id} onClick={() => action.id === "catalog" ? showCatalog() : action.id === "cart" ? showCart() : void beginCheckout()} className="min-h-9 rounded-lg border border-gray-300 bg-white px-3 text-xs font-semibold text-gray-700 hover:border-gray-400 hover:bg-gray-50">{action.label}</button>)}</div> : null}
                    <div className={`mt-1.5 px-1 text-[10px] text-gray-400 ${msg.role === "user" ? "text-right" : ""}`}>{formatTime(msg.timestamp)}</div>
                  </div>
                </div>)}
                {loading && <div className="flex items-center gap-2"><div className="mr-2 grid h-8 w-8 place-items-center rounded-full bg-green-50 text-xs font-bold text-green-700">{vendor?.vendorName?.slice(0, 1).toUpperCase() || "S"}</div><div className="flex items-center gap-2 rounded-2xl rounded-bl-md bg-[#f3f5f4] px-4 py-3 text-xs text-gray-500"><Loader2 className="h-4 w-4 animate-spin" />Thinking</div></div>}
                {!messages.length && !contextError && <div className="flex h-full min-h-72 items-center justify-center text-sm text-gray-500"><Loader2 className="mr-2 h-4 w-4 animate-spin" />Loading this store…</div>}
                <div ref={messagesEndRef} />
              </div>
            </main>
            <div className="border-t border-gray-100 bg-white px-3 py-3 sm:px-5 sm:py-4"><div className="mx-auto flex max-w-3xl items-center gap-2 rounded-xl border border-gray-200 bg-white p-1.5 focus-within:border-green-500 focus-within:ring-2 focus-within:ring-green-100"><input type="text" value={input} onChange={(event) => setInput(event.target.value)} onKeyDown={(event) => event.key === "Enter" && void handleSend()} placeholder="Ask about products or type a message…" disabled={!vendor || Boolean(contextError)} className="min-w-0 flex-1 bg-transparent px-3 py-2 text-sm outline-none placeholder:text-gray-400" /><button onClick={() => void handleSend()} disabled={loading || !vendor || !input.trim()} title="Send message" aria-label="Send message" className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground hover:brightness-95 disabled:opacity-50"><Send className="h-4 w-4" /></button></div><p className="mt-2 hidden text-center text-[10px] text-gray-400 sm:block">Powered by Swiftree</p></div>
          </div>
        </section>

        {view === "checkout" ? <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-white px-4 py-5 sm:px-6 sm:py-7 sm:rounded-xl sm:border sm:border-gray-200 sm:shadow-sm">
          <div className="mx-auto w-full max-w-3xl"><button onClick={() => setView("chat")} className="mb-5 inline-flex min-h-10 items-center gap-2 rounded-lg px-2 text-sm font-semibold text-gray-600 hover:bg-gray-100"><ArrowLeft size={17} />Back to chat</button><div className="mb-6"><p className="text-xs font-semibold uppercase tracking-wide text-green-700">Secure checkout</p><h1 className="mt-1 text-2xl font-bold tracking-tight text-gray-950">Complete your order</h1><p className="mt-1 text-sm text-gray-500">Enter your details and review your order before payment.</p></div>
            <div className="grid gap-7 lg:grid-cols-[minmax(0,1fr)_300px]">
              <div className="space-y-5">{formFields.map((field) => <label key={field.key} className="block text-sm font-medium text-gray-700">{field.label}<input required={field.required} type={field.type || "text"} value={customer[field.key]} onChange={(event) => updateCustomer(field.key, event.target.value)} className="mt-1.5 min-h-11 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm outline-none focus:border-green-600 focus:ring-2 focus:ring-green-100" /></label>)}
                {isTicket ? <div className="space-y-3 rounded-xl border border-gray-200 p-4"><h2 className="text-sm font-semibold">Attendee details</h2>{cart.map((line, lineIndex) => line.attendeeNames.map((name, attendeeIndex) => <label key={`${lineIndex}-${attendeeIndex}`} className="block text-sm text-gray-700">{line.item.name}, attendee {attendeeIndex + 1}<input value={name} onChange={(event) => setCart((previous) => previous.map((entry, index) => index === lineIndex ? { ...entry, attendeeNames: entry.attendeeNames.map((value, i) => i === attendeeIndex ? event.target.value : value) } : entry))} className="mt-1.5 min-h-11 w-full rounded-lg border border-gray-300 px-3 py-2" /></label>))}</div> : <div className="space-y-4 rounded-xl border border-gray-200 p-4"><h2 className="text-sm font-semibold">Delivery</h2>
                  <label className="block text-sm font-medium text-gray-700">Delivery method<select value={deliveryMethod} onChange={(event) => { setDeliveryMethod(event.target.value); setDeliveryRateId(""); setDeliveryOptions([]); setDeliveryOptionIndex(""); setFoodOrderKey(""); setPreviewPricing(null); }} className="mt-1.5 min-h-11 w-full rounded-lg border border-gray-300 px-3 py-2">{(vendor?.fulfillmentModes.length ? vendor.fulfillmentModes : ["vendor"]).map((mode) => <option key={mode} value={mode}>{mode === "vendor" ? "Vendor delivery" : mode === "pickup" ? "Store pickup" : mode === "gig" ? "GIG Logistics" : mode === "sendbox" ? "Sendbox" : mode === "relay" ? "Relay" : mode}</option>)}</select></label>
                  {deliveryMethod === "vendor" && Boolean(vendor?.vendorDeliveryRates.length) && <label className="block text-sm font-medium text-gray-700">Delivery area<select value={deliveryRateId} onChange={(event) => { setDeliveryRateId(event.target.value); setPreviewPricing(null); }} className="mt-1.5 min-h-11 w-full rounded-lg border border-gray-300 px-3 py-2"><option value="">Select delivery area</option>{vendor?.vendorDeliveryRates.map((rate) => <option key={rate.id} value={rate.id}>{rate.location} · {money(Number(rate.rate), vendor.currency)}</option>)}</select></label>}
                  {needsCheckoutPreview && <div className="space-y-3"><button type="button" onClick={() => void getDeliveryQuote()} disabled={quoteLoading || (deliveryMethod === "vendor" && Boolean(vendor?.vendorDeliveryRates.length) && !deliveryRateId)} className="min-h-10 rounded-lg border border-gray-300 px-3 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50">{quoteLoading ? "Calculating…" : previewPricing ? needsCourierQuote ? "Refresh delivery rates and total" : "Refresh total" : needsCourierQuote ? "Get delivery rates and total" : "Calculate total"}</button>{needsCourierQuote && deliveryOptions.length > 1 && <label className="block text-sm font-medium text-gray-700">Choose delivery rate<select value={deliveryOptionIndex} onChange={(event) => setDeliveryOptionIndex(event.target.value)} className="mt-1.5 min-h-11 w-full rounded-lg border border-gray-300 px-3 py-2">{deliveryOptions.map((option, index) => <option key={`${option.rate_card_id || option.service_code || index}`} value={index}>{option.name || option.service_code || `Option ${index + 1}`} · {money(Number(option.fee || 0), vendor?.currency || "NGN")}</option>)}</select></label>}{needsCourierQuote && deliveryOptions.length === 1 && <p className="text-sm text-gray-600">{deliveryOptions[0].name || "Delivery"}: {money(Number(deliveryOptions[0].fee || 0), vendor?.currency || "NGN")}</p>}</div>}
                </div>}
                {(!isTicket || ticketNeedsPayment) && <fieldset className="space-y-2"><legend className="mb-2 text-sm font-semibold text-gray-800">Payment method</legend>{paymentMethods.length ? <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">{paymentMethods.map((method) => <button key={method.id} type="button" aria-pressed={paymentMethod === method.id} onClick={() => setPaymentMethod(method.id)} className={`flex min-h-12 items-center justify-between rounded-lg border px-3 py-2 text-sm font-semibold transition-colors ${paymentMethod === method.id ? "border-green-600 bg-green-50 text-gray-900 ring-1 ring-green-600" : "border-gray-300 bg-white text-gray-700 hover:border-gray-400"}`}>{method.label || method.name || method.id}{paymentMethod === method.id && <Check size={17} className="text-green-700" />}</button>)}</div> : <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">This store has no payment method enabled right now. Contact the store to arrange payment before placing an order.</p>}</fieldset>}
                {checkoutError && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{checkoutError}</p>}
                <button disabled={checkoutLoading || ((!isTicket || ticketNeedsPayment) && !paymentMethod) || (deliveryMethod === "vendor" && Boolean(vendor?.vendorDeliveryRates.length) && !deliveryRateId) || (needsCheckoutPreview && !previewPricing) || (needsCourierQuote && (!selectedDeliveryOption || (isFood && !foodOrderKey)))} onClick={() => void placeOrder()} className="min-h-12 w-full rounded-xl bg-primary px-4 py-3 text-sm font-bold text-primary-foreground hover:brightness-95 disabled:opacity-50">{checkoutLoading ? "Placing order…" : "Place order"}</button>
              </div>
              <aside className="h-fit rounded-xl border border-gray-200 bg-gray-50 p-4"><h2 className="text-sm font-bold text-gray-900">Order summary</h2><div className="mt-4 space-y-3">{cart.map((line, index) => <div key={`${line.item.id}-${index}`} className="flex items-start justify-between gap-3 text-sm"><span className="min-w-0"><span className="block font-medium text-gray-800">{line.item.name}</span><span className="text-xs text-gray-500">{line.optionName || "Standard option"} × {line.quantity}</span></span><span className="shrink-0 tabular-nums text-gray-700">{money(cartLineTotal(line), vendor?.currency || "NGN")}</span></div>)}</div><div className="mt-4 space-y-2 border-t border-gray-200 pt-3 text-sm"><div className="flex justify-between"><span className="text-gray-600">Items</span><span className="tabular-nums">{money(subtotal, vendor?.currency || "NGN")}</span></div>{previewPricing && <div className="flex justify-between"><span className="text-gray-600">Platform fee</span><span className="tabular-nums">{money(Number(previewPricing.platform_fee || 0), vendor?.currency || "NGN")}</span></div>}{previewPricing && <div className="flex justify-between"><span className="text-gray-600">Delivery</span><span className="tabular-nums">{deliveryFeeEstimate ? money(deliveryFeeEstimate, vendor?.currency || "NGN") : "Free"}</span></div>}<div className="flex justify-between border-t border-gray-200 pt-3 font-bold"><span>{previewPricing ? "Estimated total" : isTicket ? "Ticket subtotal" : "Estimated subtotal"}</span><span className="tabular-nums">{money(previewPricing ? Number(previewPricing.total_before_delivery || subtotal) + deliveryFeeEstimate : subtotal, vendor?.currency || "NGN")}</span></div></div><p className="mt-3 text-xs leading-5 text-gray-500">Final confirmation is sent after your payment is verified.</p></aside>
            </div>
          </div>
        </section> : <aside className="hidden w-[340px] shrink-0 flex-col rounded-xl border border-gray-200 bg-white p-5 shadow-sm lg:flex"><div className="flex items-center justify-between"><div><h2 className="text-base font-bold text-gray-950">Your order</h2><p className="mt-0.5 text-xs text-gray-500">{cartCount} {cartCount === 1 ? "item" : "items"}</p></div><ShoppingCart size={19} className="text-gray-500" /></div><div className="mt-5 min-h-0 flex-1 overflow-y-auto">{cartContents()}</div></aside>}
      </div>

      {cartVisible && <div className="fixed inset-0 z-40 flex items-end justify-center bg-gray-950/40 lg:hidden" onClick={(event) => { if (event.target === event.currentTarget) setCartVisible(false); }}><section role="dialog" aria-modal="true" aria-label="Your order" className="relative max-h-[85dvh] w-full overflow-y-auto rounded-t-2xl bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl"><div className="mb-5 flex items-center justify-between"><div><h2 className="text-lg font-bold text-gray-950">Your order</h2><p className="mt-0.5 text-xs text-gray-500">{cartCount} {cartCount === 1 ? "item" : "items"}</p></div><button onClick={() => setCartVisible(false)} aria-label="Close order" className="grid h-9 w-9 place-items-center rounded-lg text-gray-500 hover:bg-gray-100"><X size={19} /></button></div>{cartContents()}</section></div>}

      {selectedItem && <div className="fixed inset-0 z-50 flex items-end justify-center bg-gray-950/45 sm:items-center sm:p-5" onClick={(event) => { if (event.target === event.currentTarget) setSelectedItem(null); }}><section role="dialog" aria-modal="true" aria-label={`Options for ${selectedItem.name}`} className="flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:max-w-xl sm:rounded-2xl"><div className="flex items-center justify-between border-b border-gray-100 px-5 py-4"><div><p className="text-xs font-semibold text-green-700">Customize your selection</p><h2 className="mt-0.5 text-base font-bold text-gray-950">{selectedItem.name}</h2></div><button onClick={() => setSelectedItem(null)} aria-label="Close item options" className="grid h-9 w-9 place-items-center rounded-lg text-gray-500 hover:bg-gray-100"><X size={19} /></button></div><div className="min-h-0 flex-1 overflow-y-auto p-5">{selectedItem.image && <img src={selectedItem.image} alt={selectedItem.name} className="mb-4 h-44 w-full rounded-xl bg-gray-100 object-cover" />}{selectedItem.description && <p className="mb-4 text-sm leading-6 text-gray-600">{selectedItem.description}</p>}
          {isFood && <label className="mb-5 block text-sm font-semibold text-gray-800">Choose an option<select value={selectedOptionId} onChange={(event) => setSelectedOptionId(event.target.value)} className="mt-2 min-h-11 w-full rounded-lg border border-gray-300 bg-white px-3 font-normal outline-none focus:border-green-600"> <option value="">Select an option</option>{selectedItem.options?.portions?.map((option) => <option key={option.id} value={option.id}>{option.name} · {money(option.price, vendor?.currency || "NGN")}</option>)}{selectedItem.options?.bundles?.map((option) => <option key={option.id} value={option.id}>{option.name} · {money(option.price, vendor?.currency || "NGN")}</option>)}{selectedItem.options?.servingPrices?.map((option) => <option key={option.servingType} value={option.servingType}>{option.servingType} · {money(option.price, vendor?.currency || "NGN")}</option>)}</select></label>}
          {isTicket && <label className="mb-5 block text-sm font-semibold text-gray-800">Ticket type<select value={selectedOptionId} onChange={(event) => setSelectedOptionId(event.target.value)} className="mt-2 min-h-11 w-full rounded-lg border border-gray-300 bg-white px-3 font-normal outline-none focus:border-green-600"><option value="">Select ticket type</option>{selectedItem.options?.tickets?.filter((ticket) => ticket.remaining > 0).map((ticket) => <option key={ticket.id} value={ticket.id}>{ticket.name} · {money(ticket.price, vendor?.currency || "NGN")} · {ticket.remaining} left</option>)}</select></label>}
          {!isFood && !isTicket && itemVariants(selectedItem).length > 0 && <label className="mb-5 block text-sm font-semibold text-gray-800">Choose an option<select value={itemVariants(selectedItem).indexOf(selectedVariant || {})} onChange={(event) => setSelectedVariant(itemVariants(selectedItem)[Number(event.target.value)] || null)} className="mt-2 min-h-11 w-full rounded-lg border border-gray-300 bg-white px-3 font-normal outline-none focus:border-green-600">{itemVariants(selectedItem).map((variant, index) => { const label = Object.entries(variant).filter(([key, value]) => key !== "price" && value != null && typeof value !== "object").map(([key, value]) => `${key}: ${String(value)}`).join(" · "); return <option key={index} value={index}>{label || `Option ${index + 1}`}{variant.price != null ? ` · ${money(Number(variant.price), vendor?.currency || "NGN")}` : ""}</option>; })}</select></label>}
          {isFood && selectedItem.options?.addOns?.map((group) => <fieldset key={group.name} className="mb-5 rounded-xl border border-gray-200 p-4"><legend className="px-1 text-sm font-semibold text-gray-800">{group.name}{group.required ? " · Required" : ""}</legend><div className="divide-y divide-gray-100">{group.options.map((option) => <label key={option.id} className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-gray-700"><input className="h-4 w-4 accent-green-600" type={group.selection === "multiple" ? "checkbox" : "radio"} name={`${selectedItem.id}-${group.name}`} checked={(selectedAddOns[group.name] || []).includes(option.id)} onChange={() => setSelectedAddOns((previous) => ({ ...previous, [group.name]: group.selection === "multiple" ? (previous[group.name] || []).includes(option.id) ? previous[group.name].filter((id) => id !== option.id) : [...(previous[group.name] || []), option.id] : [option.id] }))} /><span className="flex-1">{option.name}</span>{option.price ? <span className="text-xs tabular-nums text-gray-500">+{money(option.price, vendor?.currency || "NGN")}</span> : null}</label>)}</div></fieldset>)}
          <label className="block text-sm font-semibold text-gray-800">Quantity<div className="mt-2 flex h-11 w-32 items-center justify-between rounded-lg border border-gray-300"><button type="button" onClick={() => setQuantity(Math.max(1, quantity - 1))} aria-label="Decrease quantity" className="grid h-10 w-10 place-items-center text-gray-600"><Minus size={15} /></button><span className="text-sm font-semibold tabular-nums">{quantity}</span><button type="button" onClick={() => setQuantity(Math.min(20, quantity + 1))} aria-label="Increase quantity" className="grid h-10 w-10 place-items-center text-gray-600"><Plus size={15} /></button></div></label>
        </div><div className="border-t border-gray-100 p-5"><button onClick={() => { addSelectedItem(); }} disabled={Boolean(((isFood && (selectedItem.options?.portions?.length || selectedItem.options?.bundles?.length || selectedItem.options?.servingPrices?.length) || isTicket && selectedItem.options?.tickets?.length) && !selectedOptionId) || (!isFood && !isTicket && itemVariants(selectedItem).length && !selectedVariant) || (isFood && selectedItem.options?.addOns?.some((group) => group.required && !(selectedAddOns[group.name]?.length))))} className="min-h-12 w-full rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground hover:brightness-95 disabled:opacity-50">Add to order</button></div></section></div>}
    </div>
  );
}
