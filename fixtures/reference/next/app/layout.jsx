import "./styles.css";

export const metadata = {
  title: "Aletha reference app",
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
