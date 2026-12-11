// /app/src/components/ui/tabs.tsx

import { useState, createContext, useContext, ReactNode } from "react";

interface TabsContextType {
  value: string;
  setValue: (v: string) => void;
}

const TabsContext = createContext<TabsContextType | null>(null);

export function Tabs({
  defaultValue,
  children,
  className = "",
}: {
  defaultValue: string;
  children: ReactNode;
  className?: string;
}) {
  const [value, setValue] = useState(defaultValue);
  return (
    <TabsContext.Provider value={{ value, setValue }}>
      <div className={className}>{children}</div>
    </TabsContext.Provider>
  );
}

export function TabsList({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div role="tablist" className={`flex gap-2 mb-4 border-b ${className}`}>
      {children}
    </div>
  );
}

export function TabsTrigger({ children, value }: { children: ReactNode; value: string }) {
  const ctx = useContext(TabsContext);
  if (!ctx) throw new Error("TabsTrigger must be used within Tabs");

  const isActive = ctx.value === value;

  return (
    <button
      type="button"
      role="tab"
      aria-selected={isActive}
      onClick={() => ctx.setValue(value)}
      className={`px-4 py-2 text-sm font-medium rounded-t border-t border-r border-l ${
        isActive
          ? "bg-brand-linen text-brand-blue border-brand-gray"
          : "bg-white text-brand-black border-transparent"
      }`}
    >
      {children}
    </button>
  );
}

export function TabsContent({ children, value }: { children: ReactNode; value: string }) {
  const ctx = useContext(TabsContext);
  if (!ctx) throw new Error("TabsContent must be used within Tabs");
  return ctx.value === value ? (
    <div role="tabpanel" className="p-4 border rounded-b bg-white">
      {children}
    </div>
  ) : null;
}
