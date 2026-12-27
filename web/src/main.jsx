import { createRoot } from "react-dom/client";
import { Find } from "./Find.jsx";
import { Graph3D } from "./Graph3D.jsx";

const graph = new URLSearchParams(location.search).has("graph");
createRoot(document.getElementById("root")).render(graph ? <Graph3D /> : <Find />);
