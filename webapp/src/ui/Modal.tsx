// SPDX-FileCopyrightText: (C) 2026 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import { createEffect, createSignal, JSX, on, onCleanup, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { Modal as BootstrapModal } from "bootstrap";

export interface ModalProps {
  show: boolean;
  // The user asked to close the modal: Escape, a click on the backdrop,
  // or a data-bs-dismiss="modal" button. The modal stays open until
  // `show` turns false.
  onHide?: () => void;
  size?: "sm" | "lg" | "xl";
  scrollable?: boolean;
  // The .modal-header, .modal-body and .modal-footer elements.
  children?: JSX.Element;
}

// A Bootstrap modal controlled by `show`. Bootstrap's own script runs
// the backdrop, the transitions, the focus trap and the scroll lock.
//
// The dialog is rendered at the end of <body>, and it and its children
// exist only from the moment `show` turns true until the hide
// transition has finished.
//
// The owner may be unmounted while the modal is open: the dialog goes at
// once and the backdrop fades out. There is one known flaw. If the owner
// is unmounted in the first 150 ms or so after `show` turned true, while
// only the backdrop has started to fade in, Bootstrap puts the removed
// dialog back into <body>, shows it and then hides it. The stale dialog
// is on screen for about half a second before everything is removed.
export function Modal(props: ModalProps) {
  const [mounted, setMounted] = createSignal(false);

  createEffect(
    on(
      () => props.show,
      (show) => {
        if (show) {
          setMounted(true);
        }
      },
    ),
  );

  return (
    <Show when={mounted()}>
      <Portal>
        <ModalDialog
          show={props.show}
          onHide={() => props.onHide?.()}
          onExited={() => setMounted(false)}
          size={props.size}
          scrollable={props.scrollable}
        >
          {props.children}
        </ModalDialog>
      </Portal>
    </Show>
  );
}

function ModalDialog(props: {
  show: boolean;
  onHide: () => void;
  // The hide transition has finished.
  onExited: () => void;
  size?: ModalProps["size"];
  scrollable?: boolean;
  children?: JSX.Element;
}) {
  let element!: HTMLDivElement;
  let modal: BootstrapModal | undefined;
  // What the owner asked for. Bootstrap's own state lags behind it
  // while a transition runs.
  let wanted = false;
  // Between Bootstrap's show and hidden events.
  let visible = false;
  let disposed = false;
  let opener: Element | null = null;

  // Bootstrap ignores show() and hide() while a transition is running,
  // so this is called again as each transition ends.
  const sync = () => {
    if (wanted) {
      modal!.show();
    } else {
      modal!.hide();
    }
  };

  // Bootstrap sees Escape only while the focus is inside the modal,
  // which it is not until the show transition has finished.
  const onDocumentKeyDown = (event: KeyboardEvent) => {
    const target = event.target;
    if (
      event.key === "Escape" &&
      wanted &&
      !(target instanceof Element && target.closest(".modal"))
    ) {
      props.onHide();
    }
  };

  const create = () => {
    const created = new BootstrapModal(element);
    document.addEventListener("keydown", onDocumentKeyDown);
    element.addEventListener("show.bs.modal", () => {
      visible = true;
      opener = document.activeElement;
    });
    element.addEventListener("shown.bs.modal", sync);
    element.addEventListener("hide.bs.modal", (event) => {
      // Bootstrap is closing the modal on the user's request. `show`
      // decides, so cancel this and ask the owner instead.
      if (wanted) {
        event.preventDefault();
        props.onHide();
      }
    });
    element.addEventListener("hidden.bs.modal", () => {
      visible = false;
      if (disposed) {
        // Bootstrap moves a detached modal into <body> to show it.
        created.dispose();
        element.remove();
        return;
      }
      if (wanted) {
        sync();
        return;
      }
      if (opener instanceof HTMLElement && opener.isConnected) {
        opener.focus();
      }
      props.onExited();
    });
    return created;
  };

  createEffect(
    on(
      () => props.show,
      (show) => {
        wanted = show;
        if (!modal) {
          if (!show) {
            // Closed again before it was ever shown.
            props.onExited();
            return;
          }
          modal = create();
        }
        sync();
      },
    ),
  );

  onCleanup(() => {
    disposed = true;
    wanted = false;
    document.removeEventListener("keydown", onDocumentKeyDown);
    if (!modal) {
      return;
    }
    if (visible) {
      // Let Bootstrap remove the backdrop and the scroll lock. The
      // hidden handler disposes of the instance.
      sync();
    } else {
      modal.dispose();
    }
  });

  const dialogClass = () =>
    [
      "modal-dialog",
      props.size && `modal-${props.size}`,
      props.scrollable && "modal-dialog-scrollable",
    ]
      .filter(Boolean)
      .join(" ");

  return (
    <div ref={element} class="modal fade" tabindex="-1">
      <div class={dialogClass()}>
        <div class="modal-content">{props.children}</div>
      </div>
    </div>
  );
}
