// The shapes the backend returns.

export type Category = "top" | "bottom" | "dress" | "outerwear" | "shoes" | "accessory" | "jewelry" | "bag" | "umbrella";

export interface GarmentColor {
  name: string;
  hex: string;
  share: number;
}

export interface Garment {
  id: string;
  name: string;
  category: Category;
  subcategory: string;
  /** backend: the specific type, from config/types.yaml; null when nothing fits */
  type?: string | null;
  wear_group: string;
  colors: GarmentColor[];
  pattern: string;
  texture: string;
  silhouette: string;
  /** wide: too full to go under a cardigan */
  sleeves?: "sleeveless" | "short" | "long" | "wide" | null;
  /** of a top; cropped ones don't go with leggings */
  length?: "cropped" | "regular" | "long" | null;
  styles: string[];
  formality: number;
  warmth: number;
  seasons: string[];
  layer: "base" | "mid" | "outer";
  /** backend: a label that contradicts the piece's name, and the value that would fit */
  label_check?: { field: "category" | "layer"; sounds_like: string; value: string } | null;
  occasions: string[];
  material?: string;
  comfort?: number;
  care?: string;
  image: string | null;
  /** backend: processing | labelling | ready | failed */
  status?: string;
  /** backend: the user has checked the AI's labels */
  reviewed?: boolean;
  /** backend: fields the user set; these win over the AI */
  user_set?: string[];
  /** backend: why processing failed, or a note such as "Not labelled" */
  error?: string | null;
  /** backend: rotate (degrees counter-clockwise), no_clean, AI enhancement on/off and hint */
  image_settings?: ImageSettings;
  /** backend: the rotation the piece had before you first changed it */
  rotate_home?: number;
  /** backend: the image shown is the AI-enhanced cut-out */
  enhanced?: boolean;
  /** backend: the cut-out before AI enhancement */
  basic_image?: string | null;
  /** backend: none | queued | running | done | failed */
  enhance_status?: string;
  enhance_error?: string | null;
}

export type Look = "ironed" | "neat" | "crisp";

export interface ImageSettings {
  rotate?: number;
  no_clean?: boolean;
  /** how the photo was lit: auto (default), yellow (correct warm bulbs harder), off (as photographed) */
  light?: "auto" | "yellow" | "off";
  enhance?: boolean;
  enhance_note?: string;
  /** this piece's own look; missing or null: what Settings says */
  enhance_look?: Look[] | null;
}

export type FacetName =
  | "occasion"
  | "temperature"
  | "weather"
  | "palette"
  | "style"
  | "comfort"
  | "effort"
  | "activity";

export interface Outfit {
  id: string;
  name: string;
  garments: string[];
  facets: Partial<Record<FacetName, string[]>>;
  temp_c: [number, number];
  palette: string[];
  scores: { comfort: number; style: number; versatility: number };
  substitutions?: { replace: string; with: string[] }[];
  note: string;
  /** has leggings: never borrowed for a related occasion */
  workout_only?: boolean;
  /** made or changed by the user; never dropped by a build */
  handmade?: boolean;
  /** handmade: the look it was edited from, which may be gone */
  based_on?: string | null;
  /** handmade: what is missing or doesn't go together */
  problems?: string[];
  /** handmade: false when something is missing, so it is never planned by itself */
  complete?: boolean;
}

export interface Analysis {
  version: number;
  stats: {
    garments: number;
    outfits: number;
    by_category: Record<string, number>;
    colors: GarmentColor[];
  };
  stale?: boolean;
  computed_at?: string;
  style_dna: {
    /** the rest is missing in analyses made without AI or before these existed */
    headline?: string;
    summary: string;
    silhouettes: string[];
    aesthetics: string[];
    traits?: { aspect: string; note: string }[];
    /** shown with a name made from the pieces (comboName) */
    formulas?: { garments: string[]; note: string }[];
  };
  inspiration?: {
    styles: { name: string; why: string; try_it: string; garments: string[] }[];
    brands: { name: string; price: string; known_for: string; why: string }[];
    searches: string[];
  } | null;
  heavy_lifters: { garment: string; outfits: number; note: string }[];
  forgotten: { garment: string; outfits: number; note: string }[];
  redundant: { garments: string[]; note: string }[];
  laundry: { title: string; note: string }[];
  missing_links: { facet: string; value: string; outfits: number; note: string }[];
  worth_adding: {
    name: string;
    category: string;
    priority: number;
    new_outfits: number;
    pairs_with: string[];
    why: string;
  }[];
}

export interface Occasion {
  id: string;
  label: string;
  related?: string[];
}

export interface WearGroup {
  weekly_limit: number;
  wears_before_wash: number | null;
}

/** What the user can change about laundry. Missing: the default. */
export interface LaundryRules {
  /** wear group → wears before it is washed */
  wears?: Record<string, number>;
  /** pieces in a full load */
  load?: number;
  /** longest time between washes, in days */
  longest?: number;
  /** wash while this percentage of the stretch is left */
  keep?: number;
}

/** What the user did with the laundry; what was worn follows from the plan. */
export interface WashLog {
  /** piece → the last day whose wears that wash covered */
  washed: Record<string, string>;
  /** date → planned pieces that weren't worn after all */
  unworn: Record<string, string[]>;
  /** piece put in the hamper by hand → the first day it can't be worn; no look is planned with it until it is washed */
  added?: Record<string, string>;
  /** the day the user said they hadn't washed yet, so the reminder waits */
  asked?: string;
  /** split the hamper into darks, lights and colours */
  sort?: boolean;
}

export interface AppConfig {
  version: number;
  temperature_bands_c: Record<string, [number, number]>;
  facets: Record<string, string[]>;
  weather_thresholds: {
    precipitation_probability: number;
    wind_kmh: number;
    swing_c: number;
    day_hours: [number, number];
  };
  occasions: Occasion[];
  /** the specific types of each category, in the order to show them */
  types: Record<string, string[]>;
  wear_groups: Record<string, WearGroup>;
  default_group_by_category: Record<string, string>;
  preferences: {
    units: "fahrenheit" | "celsius";
    fallback_location: { name: string; latitude: number; longitude: number };
    laundry_weekdays: string[];
    routine: Record<string, string>;
  };
}

export interface WardrobeData {
  garments: Garment[];
  outfits: Outfit[];
  analysis: Analysis | null;
  config: AppConfig | null;
}
