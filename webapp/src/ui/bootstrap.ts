// SPDX-FileCopyrightText: (C) 2026 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

// Bootstrap's script, for markup that is driven by its data attributes:
// data-bs-toggle="dropdown", data-bs-toggle="collapse" and
// data-bs-dismiss="alert". Import this module, for its side effects,
// from every file that uses them.

import { Dropdown } from "bootstrap";

// Close a dropdown menu before the handler of the item that was clicked
// runs. Bootstrap closes menus from its own click listener on the
// document, which may run after that handler, and it leaves a menu open
// when its toggle is disabled: as it would be if the handler had just
// disabled it, for a pending state.
document.addEventListener(
  "click",
  (event) => {
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    const toggle = target
      .closest(".dropdown-menu.show .dropdown-item")
      ?.closest(".dropdown-menu")
      ?.parentElement?.querySelector(':scope > [data-bs-toggle="dropdown"]');
    if (toggle) {
      Dropdown.getInstance(toggle)?.hide();
    }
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
    Dropdown.getInstance(event.target)?.dispose();
  }
});
