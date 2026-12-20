"use client";

import React, { useEffect, useState } from "react";
import { useTheme } from "next-themes";
import { Trans, useTranslation } from "react-i18next";
import validator from "validator";
import { FaCheck, FaExclamationTriangle, FaGithub, FaGoogle } from "react-icons/fa";
import { LuLoader as LuLoader2 } from "react-icons/lu";
import { ArrowLeft, Cloud, HardDrive, Moon, Server, Settings2, Sun } from "lucide-react";
import { NeuronLogo } from "@/components/neuron-logo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/field";
import { PasswordInput } from "@/components/ui/password-input";
import { PinInput } from "@/components/ui/pin-input";
import { TurnstileWidget } from "@/components/ui/turnstile-widget";
import { LanguageSwitcher } from "@/components/language-switcher";
import { toaster } from "@/components/ui/toaster";
import { useSocialAuth } from "@/hooks/use-social-auth";
import useAuthStore from "@/stores/auth";
import useSigninStore from "@/stores/signin";
import useSignupStore from "@/stores/signup";
import useSidebarStore from "@/stores/sidebar";
import { env } from "@/lib/env";
import { getDesktopBridge, type ServerProfile } from "@/lib/desktop-bridge";
import { cn } from "@/lib/utils";

type AuthScreenMode = "signin" | "signup" | "forgot";

export default function DesktopAuthScreen() {
  const { t } = useTranslation("auth");
  const { resolvedTheme, setTheme } = useTheme();
  const bridge = getDesktopBridge();

  const auth = useAuthStore();
  const signin = useSigninStore();
  const signup = useSignupStore();
  const sidebar = useSidebarStore();

  const [mode, setMode] = useState<AuthScreenMode>("signin");
  const [activeProfile, setActiveProfile] = useState<ServerProfile | null>(null);

  // Forgot password state
  const [resetStep, setResetStep] = useState<1 | 2 | 3>(1);
  const [resetEmail, setResetEmail] = useState("");
  const [resetOtp, setResetOtp] = useState("");
  const [resetToken, setResetToken] = useState("");
  const [resetPassword, setResetPassword] = useState("");
  const [resetPasswordConfirm, setResetPasswordConfirm] = useState("");
  const [resetOtpLoading, setResetOtpLoading] = useState(false);
  const [resetValidateLoading, setResetValidateLoading] = useState(false);
  const [resetLoading, setResetLoading] = useState(false);
  const [resetTurnstileToken, setResetTurnstileToken] = useState("");
  const [resetTurnstileKey, setResetTurnstileKey] = useState(0);

  // Sign up Turnstile state
  const [signupTurnstileToken, setSignupTurnstileToken] = useState("");
  const [signupTurnstileKey, setSignupTurnstileKey] = useState(0);
  const [captchaRequested, setCaptchaRequested] = useState(false);

  const { socialLoading, handleGoogleLogin, handleGithubLogin, resetSocialAuth } = useSocialAuth({
    onSuccess: () => {
      if (window.innerWidth > 768) sidebar.setOpen(true);
    },
  });

  useEffect(() => {
    document.title = "Neuron Runner";
    if (!bridge) return;
    let mounted = true;
    void bridge.profiles
      .list()
      .then((res) => {
        if (!mounted) return;
        const found =
          res.profiles.find((p) => p.id === res.activeProfileId) || res.profiles[0] || null;
        setActiveProfile(found);
      })
      .catch(() => {});

    const offProfile = bridge.events.onProfileChanged((profile) => {
      setActiveProfile(profile);
    });
    return () => {
      mounted = false;
      offProfile();
    };
  }, [bridge]);

  const openControlCenter = (tab: "servers" | "local" | "ssh" | "ports") => {
    window.dispatchEvent(new CustomEvent("nr-desktop:open-control-center", { detail: tab }));
  };

  const openExternalLegal = (path: string) => {
    const url = `https://neuronrunner.com${path}`;
    if (bridge) {
      void bridge.openExternal(url);
    } else {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  };

  // ── Sign In ─────────────────────────────────────────────────────────────
  const handleSignIn = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!validator.isEmail(signin.email) || signin.password.length < 8 || signin.loading || socialLoading !== null) {
      return;
    }
    signin.setLoading(true);
    try {
      await auth.signIn(signin.email, signin.password);
      toaster.create({ title: t("signin.toasts.success"), type: "success" });
      if (window.innerWidth > 768) sidebar.setOpen(true);
    } catch {
      toaster.create({ title: t("signin.toasts.invalidCredentials"), type: "error" });
    } finally {
      signin.setLoading(false);
    }
  };

  // ── Sign Up ─────────────────────────────────────────────────────────────
  const handleSendSignupOtp = async () => {
    signup.setOtpLoading(true);
    try {
      await auth.sendOtp(signup.email, signupTurnstileToken);
      signup.setOtpSent(true);
    } catch {
      toaster.create({ title: t("signup.toasts.unexpectedError"), type: "error" });
    } finally {
      setSignupTurnstileToken("");
      setSignupTurnstileKey((k) => k + 1);
      setCaptchaRequested(false);
      signup.setOtpLoading(false);
    }
  };

  const requiresCaptcha = Boolean(env.TURNSTILE_SITE_KEY);

  useEffect(() => {
    if (captchaRequested && signupTurnstileToken && !signup.otpLoading) {
      void handleSendSignupOtp();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [captchaRequested, signupTurnstileToken]);

  const handleSignUpClick = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (
      !signup.username ||
      !validator.isEmail(signup.email) ||
      signup.usernameInvalid ||
      signup.password.length < 8 ||
      signup.passwordInvalid ||
      signup.usernameChecking ||
      socialLoading !== null ||
      captchaRequested
    ) {
      return;
    }
    if (requiresCaptcha && !signupTurnstileToken) {
      setCaptchaRequested(true);
    } else {
      void handleSendSignupOtp();
    }
  };

  const handleCompleteSignUp = async () => {
    signup.setLoading(true);
    try {
      await auth.signUp(
        signup.username,
        signup.email,
        signup.password,
        signup.otpCode,
        signupTurnstileToken
      );
      toaster.create({ title: t("signup.toasts.created"), type: "success" });
      signup.setOtpSent(false);
      if (window.innerWidth > 768) sidebar.setOpen(true);
    } catch {
      toaster.create({ title: t("signup.toasts.createFailed"), type: "error" });
      setSignupTurnstileToken("");
      setSignupTurnstileKey((k) => k + 1);
    } finally {
      signup.setLoading(false);
    }
  };

  // ── Forgot Password ─────────────────────────────────────────────────────
  const resetForgotState = () => {
    setResetStep(1);
    setResetEmail("");
    setResetOtp("");
    setResetToken("");
    setResetPassword("");
    setResetPasswordConfirm("");
    setResetTurnstileToken("");
    setResetTurnstileKey((k) => k + 1);
  };

  const handleOpenForgot = () => {
    resetSocialAuth();
    setResetEmail(signin.email);
    setResetStep(1);
    setMode("forgot");
  };

  const handleSendResetOtp = async () => {
    setResetOtpLoading(true);
    try {
      await auth.sendPasswordResetOtp(resetEmail, resetTurnstileToken);
      setResetStep(2);
      toaster.create({ title: t("signin.toasts.resetCodeSent"), type: "success" });
    } catch {
      toaster.create({ title: t("signin.toasts.resetCodeFailed"), type: "error" });
    } finally {
      setResetTurnstileToken("");
      setResetTurnstileKey((k) => k + 1);
      setResetOtpLoading(false);
    }
  };

  const handleValidateResetOtp = async () => {
    setResetValidateLoading(true);
    try {
      const token = await auth.validatePasswordResetOtp(resetEmail, resetOtp);
      setResetToken(token);
      setResetStep(3);
      toaster.create({ title: t("signin.toasts.codeVerified"), type: "success" });
    } catch {
      toaster.create({ title: t("signin.toasts.invalidCode"), type: "error" });
    } finally {
      setResetValidateLoading(false);
    }
  };

  const handleResetPassword = async () => {
    if (resetPassword !== resetPasswordConfirm) {
      toaster.create({ title: t("signin.toasts.passwordsMismatch"), type: "error" });
      return;
    }
    setResetLoading(true);
    try {
      await auth.resetPassword(resetToken, resetPassword);
      toaster.create({ title: t("signin.toasts.passwordUpdated"), type: "success" });
      signin.setEmail(resetEmail);
      signin.setPassword("");
      resetForgotState();
      setMode("signin");
    } catch {
      toaster.create({ title: t("signin.toasts.passwordResetFailed"), type: "error" });
    } finally {
      setResetLoading(false);
    }
  };

  const ProfileIcon =
    activeProfile?.kind === "local"
      ? HardDrive
      : activeProfile?.kind === "self-hosted"
        ? Server
        : Cloud;

  const isDark = resolvedTheme !== "light";

  return (
    <div
      className="relative flex min-h-[calc(100dvh-var(--desktop-titlebar-height,36px)-var(--desktop-statusbar-height,28px))] w-full items-center justify-center overflow-hidden bg-background px-4 py-6"
      data-testid="desktop-auth-screen"
    >
      {/* Atmospheric Desktop Backdrop */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          backgroundImage: isDark
            ? "radial-gradient(ellipse 68% 48% at 50% -6%, rgba(99, 102, 241, 0.16), transparent 70%), radial-gradient(circle at 82% 88%, rgba(56, 189, 248, 0.08), transparent 52%), radial-gradient(circle at 18% 82%, rgba(168, 85, 247, 0.07), transparent 50%)"
            : "radial-gradient(ellipse 68% 48% at 50% -6%, rgba(99, 102, 241, 0.12), transparent 70%), radial-gradient(circle at 82% 88%, rgba(56, 189, 248, 0.08), transparent 52%)",
        }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-45 dark:opacity-35"
        style={{
          backgroundImage:
            "radial-gradient(color-mix(in srgb, var(--foreground) 14%, transparent) 1px, transparent 1px)",
          backgroundSize: "24px 24px",
          maskImage: "radial-gradient(ellipse 58% 58% at 50% 48%, black 15%, transparent 78%)",
          WebkitMaskImage: "radial-gradient(ellipse 58% 58% at 50% 48%, black 15%, transparent 78%)",
        }}
      />

      {/* Centered Login Modal Card */}
      <div
        className="relative z-10 w-full max-w-[432px] overflow-hidden rounded-2xl border border-border/90 dark:border-white/[0.09] bg-card/92 dark:bg-[#0c0c14]/90 backdrop-blur-2xl shadow-[0_24px_80px_-16px_rgba(0,0,0,0.45)] dark:shadow-[0_28px_90px_-14px_rgba(0,0,0,0.78)]"
        role="dialog"
        aria-modal="true"
        aria-label={mode === "signup" ? t("signup.title") : t("signin.title")}
        data-testid="desktop-auth-card"
      >
        {/* Top subtle accent shimmer */}
        <div
          aria-hidden="true"
          className="h-px w-full bg-gradient-to-r from-transparent via-indigo-500/70 to-transparent"
        />

        <div className="p-6 sm:p-7">
          {/* Brand Header */}
          <div className="flex flex-col items-center text-center">
            <div className="mb-3.5 flex h-12 w-12 items-center justify-center rounded-2xl border border-border/80 dark:border-white/10 bg-muted/50 dark:bg-white/[0.04] shadow-inner">
              <NeuronLogo size={26} className="text-foreground" />
            </div>

            <h1 className="text-xl font-semibold tracking-tight text-foreground">
              {mode === "signin"
                ? t("signin.title")
                : mode === "signup"
                  ? signup.otpSent
                    ? t("signup.otpTitle")
                    : t("signup.title")
                  : t("signin.forgotTitle", { step: resetStep, total: 3 })}
            </h1>

            {/* Connected Server Pill */}
            <button
              type="button"
              onClick={() => openControlCenter("servers")}
              data-testid="desktop-auth-server-pill"
              className="mt-2.5 inline-flex items-center gap-1.5 rounded-full border border-border/80 dark:border-white/[0.08] bg-muted/40 dark:bg-white/[0.03] px-3 py-1 text-[11px] text-muted-foreground hover:bg-muted/80 dark:hover:bg-white/[0.07] hover:text-foreground transition-colors"
              title="Switch between Cloud, Local Docker, or Self-Hosted server"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              <ProfileIcon className="h-3 w-3 opacity-80" />
              <span className="font-medium text-foreground/90 max-w-[200px] truncate">
                {activeProfile?.name || "Neuron Runner Cloud"}
              </span>
              <span className="text-muted-foreground/60">·</span>
              <Settings2 className="h-3 w-3 opacity-70" />
            </button>
          </div>

          {/* Segmented Mode Switcher */}
          {mode !== "forgot" && !signup.otpSent && (
            <div className="mt-5 grid grid-cols-2 rounded-xl border border-border/70 dark:border-white/[0.07] bg-muted/50 dark:bg-white/[0.03] p-1">
              <button
                type="button"
                onClick={() => {
                  resetSocialAuth();
                  setMode("signin");
                }}
                data-testid="desktop-auth-tab-signin"
                className={cn(
                  "rounded-lg py-1.5 text-xs font-medium transition-all",
                  mode === "signin"
                    ? "bg-background dark:bg-white/[0.1] text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {t("signin.trigger")}
              </button>
              <button
                type="button"
                onClick={() => {
                  resetSocialAuth();
                  setMode("signup");
                }}
                data-testid="desktop-auth-tab-signup"
                className={cn(
                  "rounded-lg py-1.5 text-xs font-medium transition-all",
                  mode === "signup"
                    ? "bg-background dark:bg-white/[0.1] text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {t("signup.trigger")}
              </button>
            </div>
          )}

          {/* ── SIGN IN ──────────────────────────────────────────────────── */}
          {mode === "signin" && (
            <div className="mt-5">
              {/* Social OAuth */}
              <div className="grid grid-cols-2 gap-2.5">
                <Button
                  type="button"
                  variant="outline"
                  className="h-10 rounded-xl border-border/80 dark:border-white/10 bg-background/60 dark:bg-white/[0.03] hover:bg-muted/80 dark:hover:bg-white/[0.07] text-xs font-medium gap-2"
                  onClick={handleGoogleLogin}
                  loading={socialLoading === "google"}
                  disabled={socialLoading !== null && socialLoading !== "google"}
                  data-testid="desktop-auth-google"
                >
                  <FaGoogle className="h-3.5 w-3.5 shrink-0" />
                  <span>Google</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="h-10 rounded-xl border-border/80 dark:border-white/10 bg-background/60 dark:bg-white/[0.03] hover:bg-muted/80 dark:hover:bg-white/[0.07] text-xs font-medium gap-2"
                  onClick={handleGithubLogin}
                  loading={socialLoading === "github"}
                  disabled={socialLoading !== null && socialLoading !== "github"}
                  data-testid="desktop-auth-github"
                >
                  <FaGithub className="h-3.5 w-3.5 shrink-0" />
                  <span>GitHub</span>
                </Button>
              </div>

              <div className="my-4 flex items-center gap-3">
                <div className="h-px flex-1 bg-border/80 dark:bg-white/[0.08]" />
                <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  {t("common.or")}
                </span>
                <div className="h-px flex-1 bg-border/80 dark:bg-white/[0.08]" />
              </div>

              <form onSubmit={(e) => void handleSignIn(e)} className="flex flex-col gap-3">
                <Field
                  invalid={!!signin.email && signin.emailInvalid}
                  label={t("fields.email.label")}
                  errorText={t("fields.email.invalid")}
                >
                  <Input
                    placeholder={t("fields.email.placeholder")}
                    type="email"
                    autoComplete="email"
                    value={signin.email}
                    onChange={(e) => signin.setEmail(e.target.value)}
                    className="h-10 rounded-xl bg-muted/35 dark:bg-white/[0.03] border-border/80 dark:border-white/10"
                    data-testid="desktop-auth-email"
                  />
                </Field>

                <div className="flex flex-col gap-1">
                  <Field
                    invalid={!!signin.password && signin.passwordInvalid}
                    errorText={t("fields.password.tooShort")}
                    label={t("fields.password.label")}
                  >
                    <PasswordInput
                      placeholder={t("fields.password.placeholder")}
                      type="password"
                      autoComplete="current-password"
                      value={signin.password}
                      onChange={(e) => signin.setPassword(e.target.value)}
                      className="h-10 rounded-xl bg-muted/35 dark:bg-white/[0.03] border-border/80 dark:border-white/10"
                      data-testid="desktop-auth-password"
                    />
                  </Field>
                  <div className="flex justify-end pt-0.5">
                    <button
                      type="button"
                      onClick={handleOpenForgot}
                      className="text-[11px] text-muted-foreground hover:text-foreground hover:underline transition-colors"
                    >
                      {t("signin.forgotLink")}
                    </button>
                  </div>
                </div>

                <Button
                  type="submit"
                  variant="default"
                  className="mt-1 h-10 w-full rounded-xl bg-foreground text-background hover:opacity-90 font-medium shadow-sm"
                  disabled={
                    !validator.isEmail(signin.email) ||
                    signin.password.length < 8 ||
                    socialLoading !== null
                  }
                  loading={signin.loading}
                  data-testid="desktop-auth-submit"
                >
                  {t("signin.submit")}
                </Button>
              </form>
            </div>
          )}

          {/* ── SIGN UP ──────────────────────────────────────────────────── */}
          {mode === "signup" && (
            <div className="mt-5">
              {signup.otpSent ? (
                <div className="flex flex-col items-center gap-4">
                  <PinInput
                    count={6}
                    onChange={(e) => signup.setOtpCode((e.target as HTMLInputElement).value)}
                  />
                  <p className="text-center text-xs text-muted-foreground">
                    <Trans
                      t={t}
                      i18nKey="signup.otpPrompt"
                      values={{ email: signup.email }}
                      components={{
                        email: <span className="font-medium text-foreground" />,
                      }}
                    />
                  </p>
                  <TurnstileWidget
                    action="signup"
                    resetKey={signupTurnstileKey}
                    onToken={setSignupTurnstileToken}
                  />
                  <div className="flex w-full items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      loading={signup.otpLoading}
                      onClick={() => {
                        signup.setOtpSent(false);
                        setSignupTurnstileToken("");
                        setSignupTurnstileKey((k) => k + 1);
                      }}
                      className="h-10 flex-1 rounded-xl"
                    >
                      {t("signup.resendCode")}
                    </Button>
                    <Button
                      type="button"
                      variant="default"
                      loading={signup.loading}
                      disabled={
                        signup.otpCode.length !== 6 ||
                        socialLoading !== null ||
                        (Boolean(env.TURNSTILE_SITE_KEY) && !signupTurnstileToken)
                      }
                      onClick={() => void handleCompleteSignUp()}
                      className="h-10 flex-1 rounded-xl bg-foreground text-background hover:opacity-90 font-medium"
                    >
                      {t("signup.verify")}
                    </Button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-2.5">
                    <Button
                      type="button"
                      variant="outline"
                      className="h-10 rounded-xl border-border/80 dark:border-white/10 bg-background/60 dark:bg-white/[0.03] hover:bg-muted/80 dark:hover:bg-white/[0.07] text-xs font-medium gap-2"
                      onClick={handleGoogleLogin}
                      loading={socialLoading === "google"}
                      disabled={socialLoading !== null && socialLoading !== "google"}
                    >
                      <FaGoogle className="h-3.5 w-3.5 shrink-0" />
                      <span>Google</span>
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      className="h-10 rounded-xl border-border/80 dark:border-white/10 bg-background/60 dark:bg-white/[0.03] hover:bg-muted/80 dark:hover:bg-white/[0.07] text-xs font-medium gap-2"
                      onClick={handleGithubLogin}
                      loading={socialLoading === "github"}
                      disabled={socialLoading !== null && socialLoading !== "github"}
                    >
                      <FaGithub className="h-3.5 w-3.5 shrink-0" />
                      <span>GitHub</span>
                    </Button>
                  </div>

                  <div className="my-4 flex items-center gap-3">
                    <div className="h-px flex-1 bg-border/80 dark:bg-white/[0.08]" />
                    <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                      {t("common.or")}
                    </span>
                    <div className="h-px flex-1 bg-border/80 dark:bg-white/[0.08]" />
                  </div>

                  <form onSubmit={handleSignUpClick} className="flex flex-col gap-3">
                    <Field
                      label={t("fields.username.label")}
                      errorText={
                        signup.usernameInvalid
                          ? signup.username
                            ? t("fields.username.taken")
                            : t("fields.username.required")
                          : t("fields.username.required")
                      }
                      invalid={!!signup.username && (signup.usernameChecking ? false : signup.usernameInvalid)}
                    >
                      <div className="relative w-full">
                        <Input
                          className="h-10 pr-10 rounded-xl bg-muted/35 dark:bg-white/[0.03] border-border/80 dark:border-white/10"
                          placeholder={t("fields.username.placeholder")}
                          value={signup.username}
                          onChange={(e) => void signup.setUsername(e.target.value)}
                        />
                        {signup.usernameChecking ? (
                          <div className="absolute top-1/2 right-3 -translate-y-1/2">
                            <LuLoader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                          </div>
                        ) : signup.username ? (
                          <div className="absolute top-1/2 right-3 -translate-y-1/2">
                            {signup.usernameInvalid ? (
                              <FaExclamationTriangle className="h-3.5 w-3.5 text-red-500" />
                            ) : (
                              <FaCheck className="h-3.5 w-3.5 text-emerald-500" />
                            )}
                          </div>
                        ) : null}
                      </div>
                    </Field>

                    <Field
                      label={t("fields.email.label")}
                      errorText={t("fields.email.invalidShort")}
                      invalid={!!signup.email && signup.emailInvalid}
                    >
                      <Input
                        type="email"
                        autoComplete="email"
                        className="h-10 rounded-xl bg-muted/35 dark:bg-white/[0.03] border-border/80 dark:border-white/10"
                        placeholder={t("fields.email.placeholder")}
                        value={signup.email}
                        onChange={(e) => signup.setEmail(e.target.value)}
                      />
                    </Field>

                    <Field
                      label={t("fields.password.label")}
                      errorText={t("fields.password.tooShort")}
                      invalid={!!signup.password && signup.passwordInvalid}
                    >
                      <PasswordInput
                        autoComplete="new-password"
                        className="h-10 rounded-xl bg-muted/35 dark:bg-white/[0.03] border-border/80 dark:border-white/10"
                        placeholder={t("fields.password.placeholder")}
                        value={signup.password}
                        onChange={(e) => signup.setPassword(e.target.value)}
                      />
                    </Field>

                    <Button
                      type="submit"
                      variant="default"
                      className="mt-1 h-10 w-full rounded-xl bg-foreground text-background hover:opacity-90 font-medium shadow-sm"
                      loading={signup.otpLoading}
                      disabled={
                        !signup.username ||
                        !validator.isEmail(signup.email) ||
                        signup.usernameInvalid ||
                        signup.password.length < 8 ||
                        signup.passwordInvalid ||
                        signup.usernameChecking ||
                        socialLoading !== null ||
                        captchaRequested
                      }
                    >
                      {t("signup.submit")}
                    </Button>

                    {captchaRequested && (
                      <TurnstileWidget
                        action="send_otp"
                        resetKey={signupTurnstileKey}
                        onToken={setSignupTurnstileToken}
                      />
                    )}

                    <p className="mt-1 text-center text-[11px] leading-relaxed text-muted-foreground">
                      <Trans
                        t={t}
                        i18nKey="signup.legalAgreement"
                        components={{
                          terms: (
                            <button
                              type="button"
                              onClick={() => openExternalLegal("/terms-of-service")}
                              className="font-medium text-foreground underline underline-offset-4 hover:text-indigo-400"
                            />
                          ),
                          privacy: (
                            <button
                              type="button"
                              onClick={() => openExternalLegal("/privacy-policy")}
                              className="font-medium text-foreground underline underline-offset-4 hover:text-indigo-400"
                            />
                          ),
                        }}
                      />
                    </p>
                  </form>
                </>
              )}
            </div>
          )}

          {/* ── FORGOT PASSWORD ──────────────────────────────────────────── */}
          {mode === "forgot" && (
            <div className="mt-5 flex flex-col gap-3.5">
              <Field
                invalid={!!resetEmail && !validator.isEmail(resetEmail)}
                label={t("fields.email.label")}
                errorText={t("fields.email.invalid")}
              >
                <Input
                  placeholder={t("fields.email.placeholder")}
                  type="email"
                  value={resetEmail}
                  onChange={(e) => setResetEmail(e.target.value)}
                  disabled={resetStep > 1}
                  className="h-10 rounded-xl bg-muted/35 dark:bg-white/[0.03] border-border/80 dark:border-white/10"
                />
              </Field>

              {resetStep === 1 && (
                <>
                  <TurnstileWidget
                    action="password_reset"
                    resetKey={resetTurnstileKey}
                    onToken={setResetTurnstileToken}
                  />
                  <Button
                    type="button"
                    variant="default"
                    className="h-10 w-full rounded-xl bg-foreground text-background hover:opacity-90 font-medium"
                    onClick={() => void handleSendResetOtp()}
                    loading={resetOtpLoading}
                    disabled={
                      !validator.isEmail(resetEmail) ||
                      (Boolean(env.TURNSTILE_SITE_KEY) && !resetTurnstileToken)
                    }
                  >
                    {t("signin.forgot.sendCode")}
                  </Button>
                </>
              )}

              {resetStep === 2 && (
                <>
                  <Field label={t("signin.forgot.verificationCode")}>
                    <PinInput
                      count={6}
                      onChange={(e) => setResetOtp((e.target as HTMLInputElement).value)}
                    />
                  </Field>
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      className="h-10 flex-1 rounded-xl"
                      onClick={() => {
                        setResetStep(1);
                        setResetTurnstileToken("");
                        setResetTurnstileKey((k) => k + 1);
                      }}
                      loading={resetOtpLoading}
                    >
                      {t("signin.forgot.resendCode")}
                    </Button>
                    <Button
                      type="button"
                      variant="default"
                      className="h-10 flex-1 rounded-xl bg-foreground text-background hover:opacity-90 font-medium"
                      onClick={() => void handleValidateResetOtp()}
                      loading={resetValidateLoading}
                      disabled={resetOtp.length !== 6}
                    >
                      {t("signin.forgot.validateCode")}
                    </Button>
                  </div>
                </>
              )}

              {resetStep === 3 && (
                <>
                  <Field
                    invalid={!!resetPassword && resetPassword.length < 8}
                    label={t("signin.forgot.newPasswordLabel")}
                    errorText={t("fields.password.tooShort")}
                  >
                    <PasswordInput
                      placeholder={t("signin.forgot.newPasswordPlaceholder")}
                      type="password"
                      value={resetPassword}
                      onChange={(e) => setResetPassword(e.target.value)}
                      className="h-10 rounded-xl bg-muted/35 dark:bg-white/[0.03] border-border/80 dark:border-white/10"
                    />
                  </Field>
                  <Field
                    invalid={!!resetPasswordConfirm && resetPasswordConfirm !== resetPassword}
                    label={t("signin.forgot.confirmPasswordLabel")}
                    errorText={t("signin.forgot.passwordsMismatch")}
                  >
                    <PasswordInput
                      placeholder={t("signin.forgot.confirmPasswordPlaceholder")}
                      type="password"
                      value={resetPasswordConfirm}
                      onChange={(e) => setResetPasswordConfirm(e.target.value)}
                      className="h-10 rounded-xl bg-muted/35 dark:bg-white/[0.03] border-border/80 dark:border-white/10"
                    />
                  </Field>
                  <Button
                    type="button"
                    variant="default"
                    className="h-10 w-full rounded-xl bg-foreground text-background hover:opacity-90 font-medium"
                    onClick={() => void handleResetPassword()}
                    loading={resetLoading}
                    disabled={
                      !resetToken ||
                      resetPassword.length < 8 ||
                      resetPasswordConfirm !== resetPassword
                    }
                  >
                    {t("signin.forgot.resetPassword")}
                  </Button>
                </>
              )}

              <button
                type="button"
                onClick={() => {
                  resetForgotState();
                  setMode("signin");
                }}
                className="inline-flex items-center justify-center gap-1.5 pt-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>{t("signin.forgot.backToSignIn")}</span>
              </button>
            </div>
          )}
        </div>

        {/* Bottom Utility Footer */}
        <div className="flex items-center justify-between gap-2 border-t border-border/70 dark:border-white/[0.06] bg-muted/25 dark:bg-white/[0.02] px-5 py-3">
          <LanguageSwitcher className="h-8 w-auto min-w-[130px] rounded-lg px-2.5 py-1 text-xs" />

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setTheme(isDark ? "light" : "dark")}
              aria-label="Toggle theme"
              title={isDark ? "Switch to light theme" : "Switch to dark theme"}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border/70 dark:border-white/[0.08] bg-background/60 dark:bg-white/[0.03] text-muted-foreground hover:text-foreground hover:bg-muted/80 transition-colors"
            >
              {isDark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </button>

            <button
              type="button"
              onClick={() => openControlCenter("local")}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border/70 dark:border-white/[0.08] bg-background/60 dark:bg-white/[0.03] px-2.5 text-[11px] font-medium text-muted-foreground hover:text-foreground hover:bg-muted/80 transition-colors"
              title="Configure Local Docker Runtime or SSH Servers"
            >
              <HardDrive className="h-3.5 w-3.5" />
              <span>Local / SSH</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
