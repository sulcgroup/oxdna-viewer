// <reference path="./three/index.d.ts" />
// <reference path="./lib/stats.js" />

// stats code 
//var stats = new stats();
//document.body.append(
//    stats.dom
//);

// scene update call definition
// An orthographic camera's depth buffer is spread evenly between near and far, so with the perspective camera's
// range (0.1 to 999999) neighbouring spheres can't be told apart in depth and their overlaps jitter.
// Fit near and far to the depth range of the loaded particles instead, padded by the simulation box so that
// it and the other scene objects around the particles aren't clipped. An orthographic near plane may be negative.
function fitOrthographicDepth(cam: THREE.OrthographicCamera) {
    const dir = cam.getWorldDirection(new THREE.Vector3());
    const p = cam.position;
    let min = Infinity, max = -Infinity;
    systems.concat(tmpSystems).forEach(sys => {
        const cm = sys.cmOffsets;
        if (!cm) return;
        for (let i = 0; i < cm.length; i += 3) {
            const depth = (cm[i] - p.x) * dir.x + (cm[i + 1] - p.y) * dir.y + (cm[i + 2] - p.z) * dir.z;
            if (depth < min) min = depth;
            if (depth > max) max = depth;
        }
    });
    if (min > max) return; // nothing loaded
    const margin = Math.max(5, box.length());
    cam.near = min - margin;
    cam.far = max + margin;
    cam.updateProjectionMatrix();
}

function render() {
    if (camera instanceof THREE.OrthographicCamera) fitOrthographicDepth(camera);
    pointlight.position.copy(camera.position);
    renderer.render(scene, camera);
    //renderer.render(pickingScene, camera);
}
function renderColorbar() {
    colorbarRenderer.render(colorbarScene, colorbarCamera);
}

// animation cycle and control updates
function animate() {
    requestAnimationFrame(animate);
    controls.update();
}

//Fix Resize problems
window.addEventListener('resize', onWindowResize, false);
function onWindowResize() {
    if (camera instanceof THREE.PerspectiveCamera){
        camera.aspect = window.innerWidth / window.innerHeight;
        camera.updateProjectionMatrix();
    }

    if (camera instanceof THREE.OrthographicCamera) {
        let frustumSize = camera.left / aspect * -2;
        aspect = window.innerWidth / window.innerHeight;
        camera.left = frustumSize * aspect / - 2;
        camera.right = frustumSize * aspect / 2;
        camera.top = frustumSize / 2;
        camera.bottom = - frustumSize / 2;
        camera.updateProjectionMatrix();
    }
    // updates the visible scene 
    renderer.setSize(window.innerWidth, window.innerHeight);
    // updates the picker texture to match the renderer 
    pickingTexture.setSize(window.innerWidth, window.innerHeight);
    controls.handleResize();

    view.updateImageResolutionText();
    render();
}

let camera: THREE.Camera
let aspect: number = window.innerWidth / window.innerHeight;

function createPerspectiveCamera(fov: number, near: number, far:number, pos:number[]) {
    const camera = new THREE.PerspectiveCamera(fov, aspect, near, far);
    camera.position.set(pos[0], pos[1], pos[2]);
    return camera
}

function createOrthographicCamera(left:number, right:number, top:number, bottom:number, near:number, far:number, pos:number[]){
    const camera = new THREE.OrthographicCamera(left, right, top, bottom, near, far);
    camera.position.set(pos[0], pos[1], pos[2]);
    return camera
}

//Setup the scene and renderer and camera 
const GREY =  new THREE.Color(0x888888);
const BLACK = new THREE.Color(0x000000);
const WHITE = new THREE.Color();
const scene = new THREE.Scene();

// Depth range of the perspective camera. The orthographic camera fits its own range to the scene (see fitOrthographicDepth).
const PERSPECTIVE_NEAR = 0.1;
const PERSPECTIVE_FAR = 999999;
camera = createPerspectiveCamera(45, PERSPECTIVE_NEAR, PERSPECTIVE_FAR, [100, 0, 0]); //create camera
const refQ = camera.quaternion.clone();

// import canvas capture library - used in video creation
declare var CCapture: any;

// Create canvas and renderer
const canvas = <HTMLCanvasElement> document.getElementById("threeCanvas");
var renderer = new THREE.WebGLRenderer({ //create renderer  //needs to be var to have it exposed for the oxdna.org webserver interface
    preserveDrawingBuffer: true,
    alpha: true,
    antialias: true,
    canvas: canvas
});
renderer.setClearColor(0x000000, 0);
renderer.setSize(window.innerWidth, window.innerHeight); //set size of renderer - where actions are recognized
document.body.appendChild(canvas); //add renderer to document body

// Colorbars are rendered on a second canvas
const colorbarCanvas = <HTMLCanvasElement> document.getElementById("colorbarCanvas");
const colorbarRenderer = new THREE.WebGLRenderer({
    canvas: colorbarCanvas,
    alpha: true
});
colorbarRenderer.setClearColor(0x000000, 0);
const colorbarCamera = new THREE.OrthographicCamera(-7, 7, 1.8, -2.5, -1, 1);
const colorbarScene = new THREE.Scene();

// set scene lighting 
// The point light follows the camera so lighting is always uniform.
const hemiLight = new THREE.HemisphereLight( 0xffffff, 0xffffff, 0.1);
scene.add( hemiLight );
const pointlight = new THREE.PointLight(0xffffff, 1.1, 0);
pointlight.position.copy(camera.position);
//pointlight.position.set(0, 50, 0);
//camera.add(pointlight);
scene.add(pointlight);
scene.add(camera);

// Add coordinate axes to scene
let dir = new THREE.Vector3(1, 0, 0);
const Origin = new THREE.Vector3(0, 0, 0);
const len: number = 10;
let arrowHelper = new THREE.ArrowHelper(dir, Origin, len, 0x800000); //create x-axis arrow
arrowHelper.name = "x-axis";
scene.add(arrowHelper); //add x-axis arrow to scene
dir = new THREE.Vector3(0, 1, 0);
arrowHelper = new THREE.ArrowHelper(dir, Origin, len, 0x008000);
arrowHelper.name = "y-axis";
scene.add(arrowHelper); //add y-axis arrow to scene
dir = new THREE.Vector3(0, 0, 1);
arrowHelper = new THREE.ArrowHelper(dir, Origin, len, 0x000080);
arrowHelper.name = "z-axis";
scene.add(arrowHelper); //add z-axis to scene

// Declare bounding box object
let boxObj: THREE.LineSegments;

function toggleBox(chkBox: HTMLInputElement) {
    if (chkBox.checked) {
        // Redraw from scratch, in case it has changed size
        redrawBox();
    }
    if (boxObj) {
        boxObj.visible = chkBox.checked;
    }
    render();
}

function redrawBox() {
    let visible: boolean;
    if (boxObj) {
        visible = boxObj.visible;
        scene.remove(boxObj);
    } else {
        visible = false;
    }
    boxObj = drawBox(box, getCenteringGoal());
    boxObj.visible = visible;
}

function setArrowsVisibility(new_visibility) {
	for(let name of ["x-axis", "y-axis", "z-axis"]) {
		let arrowHelper = scene.getObjectByName(name);
        arrowHelper.visible = new_visibility;
	}
}

// Remove coordinate axes from scene.  Hooked to "Display Arrows" checkbox on sidebar.
function toggleArrows(chkBox: HTMLInputElement) { //make arrows visible or invisible based on checkbox - functionality added to allow for cleaner images
    if (chkBox.checked) {
        setArrowsVisibility(true);
    }
    else { //if not checked, set all axes to invisible
        setArrowsVisibility(false);
    }
    render(); //update scene
}

function setFog(near?: number, far?: number) {
    near = near | view.getInputNumber("fogNear");
    far = near | view.getInputNumber("fogFar");
    let color = new THREE.Color(view.getInputValue('backgroundColor')).getHex();
    scene.fog = new THREE.Fog(color, near, far);
    render();
}

function toggleFog(near?: number, far?: number) {
    if (scene.fog == null) {
        setFog(near, far);
    }
    else {
        scene.fog = null;
    }
    render();
}

function drawBox(size: THREE.Vector3, position: THREE.Vector3): THREE.LineSegments {
    if (!position) {
        position = box.clone().divideScalar(2);
    }

    let material = new THREE.LineBasicMaterial({color: GREY});
    let points = [];

    let a = position.clone().sub(size.clone().divideScalar(2));
    let b = size.clone().add(a);

    let f = (xComp:THREE.Vector3, yComp:THREE.Vector3, zComp:THREE.Vector3)=>{
        return new THREE.Vector3(xComp.x, yComp.y, zComp.z);
    }

    // I'm sure there's a clever way to do this in a loop...
    points.push(f(a,a,a)); points.push(f(b,a,a));
    points.push(f(a,a,b)); points.push(f(b,a,b));
    points.push(f(a,b,a)); points.push(f(b,b,a));
    points.push(f(a,b,b)); points.push(f(b,b,b));

    points.push(f(a,a,a)); points.push(f(a,b,a));
    points.push(f(a,a,b)); points.push(f(a,b,b));
    points.push(f(b,a,a)); points.push(f(b,b,a));
    points.push(f(b,a,b)); points.push(f(b,b,b));

    points.push(f(a,a,b)); points.push(f(a,a,a));
    points.push(f(a,b,b)); points.push(f(a,b,a));
    points.push(f(b,a,b)); points.push(f(b,a,a));
    points.push(f(b,b,b)); points.push(f(b,b,a));

    var geometry = new THREE.BufferGeometry().setFromPoints(points);
    var boxObj = new THREE.LineSegments(geometry, material);
    scene.add(boxObj);
    return boxObj;
}

// adding mouse control to the scene 
const controls = new THREE.TrackballControls(camera, canvas);
controls.rotateSpeed = 1.5;
controls.zoomSpeed = 2; //frequently structures are large so turned this up
controls.panSpeed = 1.5;
controls.noZoom = false;
controls.noPan = false;
controls.staticMoving = true;
controls.dynamicDampingFactor = 0.2;
controls.keys = [65, 83, 68];

// following the logic of updating the scene only when the scene changes 
// controlls induce change so we update the scene when we move it  
controls.addEventListener('change', render);

const transformControls = new THREE.TransformControls(camera, renderer.domElement);
transformControls.addEventListener('change', render);
scene.add(transformControls);

transformControls.addEventListener('dragging-changed', function (event) {
    controls.enabled = !event['value'];
});


// start animation cycle / actually control update cycle 
// requestAnimationFrame could be replaced with a 
// timer event as it is misleading. 
animate();
