"use client";

import React from "react";
import { Cesar } from "../components/cesar";
import { BUTTON } from "../components/buttons";

interface ErrorBoundaryProps {
  children: React.ReactNode;
  /** Optional label for the section that failed — shown in the fallback UI */
  section?: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

/**
 * React error boundary for dashboard tabs. Catches render errors in
 * children and shows a retry-able fallback UI instead of crashing
 * the entire dashboard.
 */
export class TabErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  override componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error(
      `[Doggybrain] Error in ${this.props.section ?? "tab"}:`,
      error,
      info.componentStack
    );
  }

  handleRetry = () => {
    this.setState({ hasError: false, error: null });
  };

  override render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-[200px] flex-col items-center justify-center rounded-lg border border-border bg-bg-card px-6 py-12 text-center">
          <Cesar pose="puzzled" size={110} className="mb-3" />
          <p className="mb-2 font-display text-lg font-bold text-text">
            Something went wrong{this.props.section ? ` in ${this.props.section}` : ""}.
          </p>
          <p className="mb-5 max-w-[400px] text-[13px] text-text-muted">
            {this.state.error?.message ?? "An unexpected error occurred."}
          </p>
          <button type="button" onClick={this.handleRetry} className={BUTTON.secondary}>
            Click to retry
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
