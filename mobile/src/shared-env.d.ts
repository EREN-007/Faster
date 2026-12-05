// Le code partagé du web (../web/src) référence import.meta.env (Vite).
// L'application mobile n'en importe que des types : cette déclaration suffit à la vérification.
interface ImportMeta {
  readonly env: Record<string, string | undefined>;
}
