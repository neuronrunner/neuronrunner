export const LoadingDots = () => {
  return (
    <div className="flex items-center gap-1">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="w-2 h-2 rounded-full bg-current animate-bounce"
          style={{
            animationDuration: "1s",
            animationDelay: `${i * 0.15}s`,
          }}
        />
      ))}
    </div>
  );
};

/** Small pulsing dots used in the chat while a reply is being prepared (the original chat look). */
export const ChatLoadingDots = () => {
  return (
    <div className="inline-flex items-center gap-1.5 py-1" role="status" aria-label="Loading">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="h-1.5 w-1.5 rounded-full bg-muted-foreground/75 animate-pulse"
          style={{
            animationDuration: "1.1s",
            animationDelay: `${i * 0.2}s`,
          }}
        />
      ))}
    </div>
  );
};
