// SPDX-FileCopyrightText: (C) 2026 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

// Bootstrap's script, for markup that is driven by its data attributes:
// data-bs-toggle="dropdown", data-bs-toggle="collapse" and
// data-bs-dismiss="alert". Import this module, for its side effects,
// from every file that uses them.

import { Dropdown } from "bootstrap";

// A click on one of these inside a menu is not a choice from the menu.
const FORM_CONTROLS = "input, select, option, textarea, label, form";

// Close a dropdown menu before the handler of the item that was clicked
// runs. Bootstrap closes menus from its own click listener on the
// document, which may run after that handler, and it leaves a menu open
// when its toggle is disabled: as it would be if the handler had just
// disabled it, for a pending state.
//
// This only closes sooner what Bootstrap would close anyway. A menu
// whose toggle has data-bs-auto-close="false" or "outside" is left
// alone, as is a click on a form control in the menu.
document.addEventListener(
  "click",
  (event) => {
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    const menu = target
      .closest(".dropdown-menu.show .dropdown-item")
      ?.closest(".dropdown-menu");
    const toggle = menu?.parentElement?.querySelector(
      ':scope > [data-bs-toggle="dropdown"]',
    );
    if (!menu || !toggle) {
      return;
    }
    const autoClose = toggle.getAttribute("data-bs-auto-close");
    if (autoClose === "false" || autoClose === "outside") {
      return;
    }
    const control = target.closest(FORM_CONTROLS);
    if (control && menu.contains(control)) {
      return;
    }
    Dropdown.getInstance(toggle)?.hide();
  },
  true,
);

// Drop a dropdown's Bootstrap instance once its menu has closed; the
// data API creates another on the next click. Bootstrap keeps instances
// in a map keyed by the toggle element, which would otherwise keep
// alive every toggle that was ever opened, along with the removed
// document tree around it.
document.addEventListener("hidden.bs.dropdown", (event) => {
  if (event.target instanceof Element) {
    forgetDropdown(event.target);
    Dropdown.getInstance(event.target)?.dispose();
  }
});

// A menu that is open when its toggle leaves the document never fires
// that event: navigation removed the page under it, or a list dropped
// its row. Watch the document while any menu is open, and close and
// drop those whose toggle has gone.
const openToggles = new Set<Element>();

const removalObserver = new MutationObserver(() => {
  for (const toggle of openToggles) {
    // A toggle that was only moved is connected again by now.
    if (!toggle.isConnected) {
      forgetDropdown(toggle);
      const dropdown = Dropdown.getInstance(toggle);
      dropdown?.hide();
      dropdown?.dispose();
    }
  }
});

function forgetDropdown(toggle: Element) {
  if (openToggles.delete(toggle) && openToggles.size === 0) {
    removalObserver.disconnect();
  }
}

document.addEventListener("shown.bs.dropdown", (event) => {
  if (event.target instanceof Element) {
    if (openToggles.size === 0) {
      removalObserver.observe(document.body, {
        childList: true,
        subtree: true,
      });
    }
    openToggles.add(event.target);
  }
});
