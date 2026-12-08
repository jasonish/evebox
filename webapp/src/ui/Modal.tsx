// SPDX-FileCopyrightText: (C) 2026 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import { type JSX, Portal } from "@solidjs/web";
import { Modal as BootstrapModal } from "bootstrap";

let openModalCount = 0;

export function isModalOpen(): boolean {
  return openModalCount > 0;
}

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
// The owner may be unmounted while the modal is open, or while it is
// still opening: the dialog goes at once and the backdrop fades out.
export function Modal(props: ModalProps) {
  const [mounted, setMounted] = createSignal(false);

  createEffect(
    () => props.show,
    (show) => {
      if (show) {
        setMounted(true);
      }
    },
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
  let opening = false;
  let dismissAfterEnter = false;
  let disposed = false;
  let opener: Element | null = null;

  const releaseOpenModal = () => {
    if (visible) {
      visible = false;
      openModalCount--;
    }
  };

  // Bootstrap ignores show() and hide() while a transition is running,
  // so this is called again as each transition ends.
  const sync = () => {
    if (wanted) {
      modal!.show();
    } else {
      modal!.hide();
    }
  };

  // Bootstrap only sees Escape inside the modal. During the enter
  // transition it also ignores hide(), so remember the request ourselves.
  const onDocumentKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !wanted) {
      return;
    }
    const target = event.target;
    const targetModal = target instanceof Element && target.closest(".modal");
    if (opening && targetModal === element) {
      dismissAfterEnter = true;
    } else if (!targetModal) {
      props.onHide();
    }
  };

  const create = () => {
    const created = new BootstrapModal(element);
    let backdropPress = false;
    document.addEventListener("keydown", onDocumentKeyDown);
    element.addEventListener("show.bs.modal", () => {
      if (!visible && !disposed) {
        visible = true;
        openModalCount++;
      }
      opening = true;
      backdropPress = false;
      opener = document.activeElement;
    });
    element.addEventListener("shown.bs.modal", () => {
      opening = false;
      const dismiss = dismissAfterEnter;
      dismissAfterEnter = false;
      if (dismiss && wanted) {
        props.onHide();
      }
      sync();
    });
    // Match Bootstrap's backdrop gesture: both the press and click must
    // target the overlay, not a drag starting inside the dialog.
    element.addEventListener("mousedown", (event) => {
      backdropPress = opening && event.target === element;
    });
    element.addEventListener("click", (event) => {
      if (opening && wanted && backdropPress && event.target === element) {
        dismissAfterEnter = true;
      }
      backdropPress = false;
    });
    element.addEventListener("hide.bs.modal", (event) => {
      // Bootstrap is closing the modal on the user's request. `show`
      // decides, so cancel this and ask the owner instead.
      if (wanted) {
        event.preventDefault();
        props.onHide();
      }
    });
    element.addEventListener("hidden.bs.modal", () => {
      releaseOpenModal();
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
    () => props.show,
    (show) => {
      wanted = show;
      if (!show) {
        dismissAfterEnter = false;
      }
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
  );

  onCleanup(() => {
    disposed = true;
    wanted = false;
    document.removeEventListener("keydown", onDocumentKeyDown);
    if (!modal) {
      return;
    }
    if (visible) {
      releaseOpenModal();
      if (opening) {
        // Bootstrap cannot be stopped part way through showing the
        // modal, and it puts a removed dialog back into <body> to
        // finish. Keep that dialog from being displayed or focused, and
        // drop its transitions so that the shown handler hides it in
        // the same task.
        element.classList.remove("fade");
        element.classList.add("d-none");
      }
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
