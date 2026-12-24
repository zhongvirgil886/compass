"use client";

import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { ConfigProvider, Drawer } from "antd";
import { evalopsAntTheme } from "./set-common";

export function Modal({
  title,
  description,
  open,
  onClose,
  children,
  wide = false,
  initialFocus,
  returnFocus,
  placement = "center",
  footer,
  busy = false,
}: {
  title: string;
  description?: string;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
  initialFocus?: RefObject<HTMLElement | null>;
  returnFocus?: () => HTMLElement | null;
  placement?: "center" | "right";
  footer?: ReactNode;
  busy?: boolean;
}) {
  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (open) {
      opener.current = document.activeElement as HTMLElement | null;
    }
  }, [open]);

  function restoreFocus() {
    const target = returnFocus?.() ?? opener.current;
    if (target?.isConnected && !target.closest("[inert]")) target.focus();
  }

  return (
    <ConfigProvider theme={evalopsAntTheme}>
      <Drawer
        open={open}
        title={
          <div className="evalops-drawer-title">
            <strong>{title}</strong>
            {description && <span>{description}</span>}
          </div>
        }
        placement={placement === "center" ? "right" : placement}
        size={wide ? 960 : 640}
        rootClassName="evalops-drawer"
        destroyOnHidden={false}
        onClose={() => {
          if (!busy) onClose();
        }}
        afterOpenChange={(isOpen) => {
          if (isOpen) initialFocus?.current?.focus();
          else restoreFocus();
        }}
        keyboard={!busy}
        closable={{ disabled: busy }}
        mask={{ closable: !busy }}
        styles={{
          body: { padding: 24 },
          footer: { padding: "12px 24px", borderTop: 0 },
        }}
        footer={footer}
      >
        {children}
      </Drawer>
    </ConfigProvider>
  );
}
