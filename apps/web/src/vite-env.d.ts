/// <reference types="vite/client" />

declare module '*?url' {
  const src: string;
  export default src;
}

declare module '*?worker&inline' {
  const workerConstructor: {
    new(): Worker;
  };
  export default workerConstructor;
}

declare module '*?worker' {
  const workerConstructor: {
    new(): Worker;
  };
  export default workerConstructor;
}
