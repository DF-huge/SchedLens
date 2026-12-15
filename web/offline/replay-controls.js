function replaySelection(mode) {
  selector.value=mode;
  updateHint();
  const key="replay-r"+byId("round").value+"-"+mode;
  render(archive.runs[key]);
}
for(const button of document.querySelectorAll("[data-replay]"))
  button.onclick=()=>replaySelection(button.dataset.replay);
byId("round").onchange=()=>replaySelection(selector.value);
selector.onchange=updateHint;
startButton.onclick=()=>replaySelection(selector.value);
fixtureButton.onclick=()=>render(archive.runs.fixture);
prepareChart();
window.addEventListener("DOMContentLoaded",()=>{
  connection(true);
  replaySelection("baseline");
});
