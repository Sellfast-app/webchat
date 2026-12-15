import { ChatWidget } from "@/components/ChatWidget";

type ChatSearchParams = { storeId?: string | string[]; vendor?: string | string[] };

function firstValue(value?: string | string[]) {
  return Array.isArray(value) ? value[0] || "" : value || "";
}

export default async function ChatPage({ searchParams }: { searchParams: Promise<ChatSearchParams> }) {
  const params = await searchParams;
  const storeId = firstValue(params.storeId) || firstValue(params.vendor);
  return <ChatWidget storeId={storeId} />;
}
