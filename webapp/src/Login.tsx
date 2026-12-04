// SPDX-FileCopyrightText: (C) 2023 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

import { createEffect, createSignal, Show, createStore } from "solid-js";
import { useNavigate, useSearchParams } from "@solidjs/router";
import { LoginOptions } from "./api";
import * as API from "./api";
import { SET_IS_AUTHENTICATED } from "./global";
import { createFetch } from "./ui/createFetch";
import "./ui/bootstrap";

async function getLoginOptions(): Promise<LoginOptions> {
  let response = await fetch("api/login", {
    method: "get",
  });
  const json = await response.json();
  return json;
}

export const Login = () => {
  const [loginForm, setLoginForm] = createStore({
    username: "",
    password: "",
  });
  const [error, setError] = createSignal(false);

  const [searchParams] = useSearchParams<{
    redirectTo?: string;
  }>();
  const loginOptions = createFetch(getLoginOptions);
  createEffect(loginOptions.error, (error) => {
    if (error) console.error("Failed to load login options:", error);
  });
  const navigate = useNavigate();

  const doLogin = async (e: any) => {
    e.preventDefault();

    API.login(loginForm.username, loginForm.password)
      .then(() => {
        SET_IS_AUTHENTICATED(true);
        navigate(searchParams.redirectTo || "/inbox");
      })
      .catch((error) => {
        console.log(`Login error: ${error.toString()}`);
        setError(true);
      });
  };

  const isValid = () => {
    return loginForm.username.length > 0 && loginForm.password.length > 0;
  };

  createEffect(
    () => [loginOptions.data(), searchParams.redirectTo] as const,
    ([options, redirect]) => {
      if (options && !options.authentication.required) {
        const redirectTo = redirect || "/inbox";
        console.log(
          `No authentication required, navigating back to ${redirectTo}`,
        );
        navigate(redirectTo);
      }
    },
  );

  return (
    <>
      <div class="container mt-5">
        <div class="row">
          <div class="col" />

          <div class="col-12 col-md-8 col-lg-6">
            <Show when={error()}>
              <div
                class="alert alert-danger alert-dismissible fade show"
                role="alert"
              >
                <button
                  type="button"
                  class="btn-close"
                  data-bs-dismiss="alert"
                  aria-label="Close alert"
                />
                Login Failed
              </div>
            </Show>

            <div class={"card"}>
              <div class={"card-body"}>
                <Show when={!loginOptions.loading() && loginOptions.data()}>
                  <form onSubmit={doLogin}>
                    <div>
                      <label class="form-label">Username:</label>
                      <input
                        type="text"
                        class="form-control"
                        spellcheck="false"
                        onInput={(e) =>
                          setLoginForm((s) => {
                            s.username = e.currentTarget.value;
                          })
                        }
                        placeholder="Username..."
                      />
                    </div>

                    <div class="mt-3">
                      <label class="form-label">Password:</label>
                      <input
                        type="password"
                        class="form-control"
                        onInput={(e) =>
                          setLoginForm((s) => {
                            s.password = e.currentTarget.value;
                          })
                        }
                        placeholder="Password..."
                      />
                    </div>

                    <div class="d-grid mt-3">
                      <button
                        type="submit"
                        class="btn btn-primary"
                        disabled={!isValid()}
                      >
                        Login
                      </button>
                    </div>
                  </form>
                </Show>
              </div>
            </div>
          </div>
          <div class="col" />
        </div>
      </div>
    </>
  );
};
