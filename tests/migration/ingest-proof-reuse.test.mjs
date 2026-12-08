import test, {after} from 'node:test';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import * as fs from 'node:fs/promises';
import {constants} from 'node:fs';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {dirname,join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {physicalPath,verifyIngestPin} from '../../app/input/packages/dsh-local-media-drawing/media-files.mjs';
const root=process.env.R67_T1_SOURCE_ROOT??resolve(import.meta.dirname,'../..');
const media=await fs.readFile(join(root,'app/input/packages/dsh-local-media-drawing/media-ingest.mjs'),'utf8');
const work=await fs.readFile(join(root,'app/input/packages/dsh-delivery-results/lib/work-service.js'),'utf8');
const writer=await fs.readFile(join(root,'app/input/packages/dsh-local-media-drawing/writer-control.mjs'),'utf8');
const fixture=await fs.realpath(await fs.mkdtemp(join(tmpdir(),'r67-ingest-reuse-')));
after(()=>fs.rm(fixture,{recursive:true,force:true}));
const ownPath=join(fixture,'fixture-input.txt'),ownBytes=Buffer.from('synthetic ingest pin fixture');
await fs.writeFile(ownPath,ownBytes);
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
// Independent archived 0808 runtime/graph projection. Paths are rebound only to the ordinary fixture.
// The fixture business records remain fixture records, never a real 0808 retry.
const HISTORICAL_INGEST={"sourceSha256":"acbaa7c9f4358030731b2d8654ddc983e99363dba4a1486a5e5c237f04fd336c","bindingSha256":"c4bea0e4efa7a478b3f9119f1ccd8eb4aeb71999487ed87364d6e6aeb45abc99","implementationSha256":"40da41397ef08b1a991ac805318d668579d0554a7d994bb5c03eb1e39c9de0a8","files":[{"role":"bundled-python","runtimeRelativePath":"app/input/packages/dsh-asr-runtime-darwin-arm64/python/bin/python3.9","bytes":68816,"sha256":"9dc2566e636d2045153fcd456a745c2d1318ce94a0b3c6a0bb26884abb25cf9c"},{"role":"cover-profile-json","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/video-ip-cover-packaging/references/default-cover-style.json","bytes":2536,"sha256":"fafc4355c26909ab39ecf7dcc8bf4ac4cc94ce0d0d79045de61569b31e114568"},{"role":"cover-renderer-python","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/video-ip-cover-packaging/assets/render_covers.py","bytes":27650,"sha256":"6449255925ac68440ebb0951b64445014636ed5b2617cccca8f6718cb1eb973b"},{"role":"cover-wrapper-python","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/video-ip-cover-packaging/scripts/render_default_covers.py","bytes":19243,"sha256":"528130e029f82fd69a12df643f4028c6c4579b378a1ccb6ee1bcf5df3d955d64"},{"role":"dependencies-json","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/video-ip-cover-packaging/references/portable-dependencies.json","bytes":6611,"sha256":"07ad2b7c3b3bde02e06ae529e5eb22bdc59b7133d0c304d18c58cc3cc50e5a4b"},{"role":"dialogue-plan-python","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/dialogue_plan.py","bytes":4803,"sha256":"da2260d9d39a27441e2545da88e80d5dd02cd43ce78b3e464c93aee9e136ff2e"},{"role":"draw-python","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/draw.py","bytes":5245,"sha256":"38ed6abb6a598c51a336823c17d621bb677ce63b390c2b0f6f0454bc9b473ff9"},{"role":"editing-python","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/render_editing.py","bytes":103337,"sha256":"63767ac3845df061a6d8f9523cfbfb1c687a6baebd5e203e4e6e94108246b0a9"},{"role":"ffmpeg","runtimeRelativePath":"app/input/packages/dsh-media-runtime-darwin-arm64/bin/ffmpeg","bytes":9457376,"sha256":"5640ae6fc6f18dc95a871962e6c6c393daefa1fd83dbb42ab14a3248e4e3cafd"},{"role":"ffprobe","runtimeRelativePath":"app/input/packages/dsh-media-runtime-darwin-arm64/bin/ffprobe","bytes":9249216,"sha256":"b6b159c07ffa6357d2d99c3f62c864c36a6395a5fe221657f9eba9b4af321311"},{"role":"font-resources-python","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/font_resources.py","bytes":14046,"sha256":"6238cdcd2f9ebb891db3420b615b59021d8bdbde6247819b3acdafe6147e6854"},{"role":"ingest-python","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/render_ingest.py","bytes":69311,"sha256":"4d1d077f3ab18bd80eac7404a3800dae16b4bd3b8d5b6c855ab967669b3696c0"},{"role":"pillow-027deb67afe6c4b8a39551571bf2eee7ea819c7cf2cf27641daf7b753e63e3fc","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/WalImageFile.py","bytes":5704,"sha256":"2dfbaafd667f57fa27c2e71f51ce8659fbd8ef3fcae2cfb911d6901aeff60c3e"},{"role":"pillow-02b97f592de900f38dd52eaa4afac50b86124b72753d1c8fe1c7a0b92ab0834a","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/ImageFont.py","bytes":64292,"sha256":"ad5426df3c274c56751d2a7839e0394c72a34dece113c1ccae73a11f39aa7c43"},{"role":"pillow-050fd725e4b2fe743dfe57aeff7edcc114f67df99bf3e2bd7d2fbd5f935eb8de","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/ImageDraw2.py","bytes":7227,"sha256":"a5d54c5bb6d5c372b0857bd1661dbc31de32fb6c457eea397c77039da62a54ae"},{"role":"pillow-056374672ee74aac784fa909b379f35f2d952f43c5506ed55d3502eea98579b1","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/AvifImagePlugin.py","bytes":8994,"sha256":"e4888332f3194172e74b7b76e5726397080d5a679548d6867d1796029f95e65a"},{"role":"pillow-06d924120155659950a93c612dcc2f4e85e8efae8c55f1b28845846968440830","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/ImagePalette.py","bytes":9009,"sha256":"339b5852069d591ee6c54101cb2565ec857d40517300688a2a6021099b5d1b4c"},{"role":"pillow-0f34356487aa1b20c3aa0ecf55775a719ac6606e95c49f15f566c692e29f16ed","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/ImageTk.py","bytes":8132,"sha256":"6f94a7b5c9065ecd040ac2363267498370925fa02d10bb168743a1c6ee35bbf9"},{"role":"pillow-0f9fc5b93140e648c9f846bf3fc2ca7e9dbc9381c265a45d61b9e7011c912ce3","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/PSDraw.py","bytes":6918,"sha256":"28c0468f7bd7685a5b95a21c03d2a31454e975a978d40420818f94833aa83244"},{"role":"pillow-1046d42a9b1a59ef1a43c32a06f4fc79fe6d92fdb34a0bc788c432f697d40ff6","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/.dylibs/libwebpdemux.2.dylib","bytes":69952,"sha256":"ca0a61331331b621bd2ffd8013e7510d54c841d4bfb1d1fee7b60f0a82593c7a"},{"role":"pillow-1937aafcbf9c5991395ee927267402819622aa48d5f972336944c0ac3eaefe2f","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/GimpGradientFile.py","bytes":3906,"sha256":"67fe1351831d3f252c88fe34292229309e722c632705a20a380907ca24061161"},{"role":"pillow-19fd5b0c9c64118875c54e0c68dffb0a1ec3a511c2aeae76bb46b8c611f41dae","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/ImageChops.py","bytes":7946,"sha256":"1848e5ca67280ed03938e788c505485fde810feb3a01785bed39922d89f6b548"},{"role":"pillow-1d6802edcfffc3fa3937914f533f8c3ef5451d5bb7a22278c265d9466182f223","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/BdfFontFile.py","bytes":3285,"sha256":"3e19597c846611f9a8adb85965e48ce5e79b1a8d448bb7cbfa547d5e57d36590"},{"role":"pillow-1dc1cafebbf3c3f3c1bb7c569cbb311ea5f33a9559960bbb5b274f3221c4b1ad","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/BmpImagePlugin.py","bytes":19855,"sha256":"f9235d8f682876668a600734f1d12783acf79913db6181dece3bde211e5efad5"},{"role":"pillow-21e8d0ec0180f42c0578aee429f848a3e895edfdbe9558fd0b740e77d0f18273","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/PalmImagePlugin.py","bytes":8748,"sha256":"589d5bf08d714d20176032612299151422eed8b9696e2043e5dd47afe9b6974f"},{"role":"pillow-22de656bb98e8d9fc1ee904a47aede6917b10dec7ac119cf885bc8b779d47cdf","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/.dylibs/libXau.6.dylib","bytes":70096,"sha256":"3d4a22a48a49a260fb7a01c5d9b7947373167f55ff827ae27f036369649dadcb"},{"role":"pillow-2473347d8510787bbf3382fd1c02156b9a3f1740c69c536c1afa7bcfefcf6ec6","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/.dylibs/libsharpyuv.0.dylib","bytes":86208,"sha256":"b0d1c57ddb9c97804ae87e58d5411a5757f76b2e089ffc5049145464e6e07cc0"},{"role":"pillow-2708ce6461cf43a69c8291d689eb7df35a689b5fcd6e99b1036a934aef309d5a","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/PdfParser.py","bytes":37987,"sha256":"2e7997d029bb650c06901d6e60fe2bbd7654904466511ce6628efcce37aae952"},{"role":"pillow-280f0071c1f36ac6314d61fd40a06eabc3cd63cec4713ccb1d448e0c051bdb42","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/_tkinter_finder.py","bytes":538,"sha256":"188678b2d985854a2c987292addc5c8d2b62a1c0cd7f2267ed10627b6496c54d"},{"role":"pillow-2ae9674255a2014c46b7ea44e50a4228b85a3667d1490b60e121c6ffe1fb4a85","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/ImageGrab.py","bytes":6471,"sha256":"23d3c7a6c41fd95c8d5f84fc40bfbc6b014da2dc80cc1d661b14edfc8e456d31"},{"role":"pillow-2b65682383d612273a551d8b477c93fbb83a361ddee3efc47a19dba27780b905","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/.dylibs/libjpeg.62.4.0.dylib","bytes":633840,"sha256":"7ae685995acf6443f07cd77a4fa228cc63c94dcdaa8299bf26ae06daa74978d8"},{"role":"pillow-2ee0e7ea97bb901c4bf55e600339d77bf007a185c802d1b5c5d9771b5be19da9","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/FliImagePlugin.py","bytes":4786,"sha256":"0da5ae1fc7fef468a14b455566a1756d3dee0efd556f45419747219cd77cd8ec"},{"role":"pillow-2f229d66b86c4686ac698239f220215a38a3c976f561dfb7ad894bf0186ebe05","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/JpegImagePlugin.py","bytes":31786,"sha256":"59a0994e9766cee08ce668b8e1b372378a751173ac9cacfadeabf85c46e6f0db"},{"role":"pillow-3230bcec91f73aecf1f9fb18653941a437b65efc10b7317ad57b9c00a7485e97","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/Jpeg2KImagePlugin.py","bytes":13865,"sha256":"93d52853bf87abcbc05a2f59a28b00e1b7ee7cd26c72d05de2db4cd51171c279"},{"role":"pillow-32535045f125f2a7ff77543f0a446c1f3a7dccacccec54e1741074c1e5b03cab","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/.dylibs/libtiff.6.dylib","bytes":815216,"sha256":"864b1539cba25854260bcfe805cffbaad011c566de97237f9aa2e70c3503fb34"},{"role":"pillow-357b543698fbc071315dfdf6a0b9ad76409067f9af03175b62b9e81b9be6d393","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/.dylibs/liblzma.5.dylib","bytes":340128,"sha256":"ce3a8a8667cd33be28565be7807f4d439ce176e59f14baa5d6820c5520859917"},{"role":"pillow-388e438a0bc0aeff515e230d032201f19401bb4edd93770c5ed9988565200ba0","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/.dylibs/libavif.16.3.0.dylib","bytes":2982720,"sha256":"b01b597a063989e6e4718bec8ac331fce649afae15e4cbe816df83f129398a30"},{"role":"pillow-3a38a95d5f8396d4c92acbbe433ddfdfd445397d67d7b708b2ed4d56cf48a291","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/MicImagePlugin.py","bytes":2564,"sha256":"6a8230916572aff5fe74fbc1ea57593891776bd91dfce7ae116dec6b2e58d103"},{"role":"pillow-3bcb3337a9fbc67293327781461e6d317c96205d7fb5ce18e51f902afb8c95e4","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/BlpImagePlugin.py","bytes":16533,"sha256":"51be2f54a0449e288d04480d8b3c52704a4ed5529b0b5c3a89e716514ed3f95b"},{"role":"pillow-3c5df5ec764b38065dfb9b18881d43bc13fdd2d808e9a3cb36b69ef0d6fe3fc3","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/ContainerIO.py","bytes":4604,"sha256":"c2406a2f618301be5f877c2bb5f4c651faa2a098a90a5fa58361b16e342b4d9c"},{"role":"pillow-3e7f504011bfb19fd136d85db0aa9516bdf4ce082d5e52a28edb2eb7167c20c1","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/.dylibs/libharfbuzz.0.dylib","bytes":1763088,"sha256":"91703751266f9c2603cb61d0adf8011c2aa61c9098d0141d1e8fe9b12c10d4eb"},{"role":"pillow-3fecca69dd43c2b898807ae38d81678693196847994fb6f4b0283c188b090b75","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/_imaging.cpython-39-darwin.so","bytes":570528,"sha256":"940784edab3b29d35e0cae8ab78ca9dc21391f9f08f0a3b0eefeff337eb9223b"},{"role":"pillow-43056db2a25fdfff0ac0a305a0d3088a1ccb620126e0b8e2d8c52122910172ee","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/GimpPaletteFile.py","bytes":1815,"sha256":"60712129386c1159575631505271af84380db0971f16a5003743b4b9c1bd1be4"},{"role":"pillow-467c10f2809872ab4db9ed94e11e64bc7c172301056f031c928fe61fd4459f42","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/ImageStat.py","bytes":5325,"sha256":"4b8dc567cf6bfeee212828f9f6556e5a9c9525f85b532de2817929f43c1a3203"},{"role":"pillow-49db1caae82bfb783e7785451d1f9ee83322a1a0e86725b76b8ba2da14195ab7","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/ImageCms.py","bytes":41934,"sha256":"0396556938e3c51e8078334dbcafa19aed10a8a38c4ec728bba0540532e86f48"},{"role":"pillow-4affa5afc3d95b89b74ef49642f050ac26358b9a366b98c30b036264527524ec","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/QoiImagePlugin.py","bytes":8572,"sha256":"44f3badd0b201c0b323e973187bca678c6259e356ee604f910ba2592f26dd2f7"},{"role":"pillow-4db00e14bb1140a0f1d06c6adc5591579caaa9de04fde2db5b42dc495ba48d2f","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/WebPImagePlugin.py","bytes":10010,"sha256":"6055a8ebf158052af301fe9731b9ab178611b51e31eed61e702585ec4035dd64"},{"role":"pillow-50383280f43edbcffb820683eaa1823b1c015e8bbfd753f1a4c4f6f5dda9f4c1","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/FtexImagePlugin.py","bytes":3535,"sha256":"bf623962475f340de25b7e49cca9d6af2f6fe9182faf4a1ecc654eb80ad111a7"},{"role":"pillow-51e29dbea7b7d9a0a34881c43d832c1bf2fff5583f7c73efdc0ead2654ae9f48","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/Hdf5StubImagePlugin.py","bytes":1741,"sha256":"3ae1108a31aa5704d3486e1d076bc0c90ce637e3584f6dad8ae647147d10d12c"},{"role":"pillow-597dc8fb64541f064c3142a2c5a31a771be254ce5eaeba6747d5bc139bd46703","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/ImageColor.py","bytes":9441,"sha256":"20603d0b6ba67840ff1334b60af8fa2ac53456eb42f51b2d58860f7bcb83b159"},{"role":"pillow-598fc36bdd55ce624b6221d99682ab5fa489583895b892fad37d20aa20ceadba","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/SpiderImagePlugin.py","bytes":10249,"sha256":"06c83aa5f64c72d6acd71631fffa0bf9966c79445e65d9cbcb96be68a1098691"},{"role":"pillow-5aaecf1c7fbeaeb8c678e13d48ddf0be191c4cac222687978b12e9e971149b3e","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/GifImagePlugin.py","bytes":42201,"sha256":"4a45dba19c314e896ad2eb5e5d85f49dcad9894c72012cb0a80bab39c5408b75"},{"role":"pillow-5b63cf71490a87d1d0956d82c6eb688a4c95c7b0633c145c2164865eb4c0a8ce","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/__main__.py","bytes":133,"sha256":"2e98f8bde7fc988ee3035b1109402855869e78f0ff51cf3df3117973b5cbc750"},{"role":"pillow-5c9d51855c3e580d3a1016c31e49691c7924199605e1154ddba694d69382e794","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/GribStubImagePlugin.py","bytes":1738,"sha256":"75e807837e385f72572fcbbec7c3569f4f01b2633dc1187e260d3c1c7aef7ce7"},{"role":"pillow-5dfd49f81398df99e4e5bd04eec4b743dbb4a4de860f576f6f7e67da324fb03b","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/PcdImagePlugin.py","bytes":1601,"sha256":"570799d74f0704778d11fb28136e84391e24b71a8d1923963a7779f03852f05a"},{"role":"pillow-5f23f5c93510ed6e20ba8c18a97024addd1d7aa621269753c4979c04176694ac","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/ImageQt.py","bytes":6841,"sha256":"7506da745d8b839f4e2558e235571bcf7c2fca6a84a4bfae1191b7d9bf04f9b8"},{"role":"pillow-61e23f0f2a2acc266d0ff316df5453fc0ec317e79009c36c6b00f57819c1a94c","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/PaletteFile.py","bytes":1216,"sha256":"b2e0dd00be953258d7c38a049f5be14ede03438bdba481c6777038a313a013ab"},{"role":"pillow-643f9f2b9588cbc75fbd1819385cd9f71d58af2c6b1a9d599b6e01be15850d80","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/CurImagePlugin.py","bytes":1797,"sha256":"6c80a2c1766bcd238d581bb86cab6c8716523458fcb2ed256c3a23627b44518b"},{"role":"pillow-645310ced21da449c62a30baf1776bac84f44caa531fe337f421a95e2953f7fd","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/MspImagePlugin.py","bytes":5892,"sha256":"a3193f30b503bf3278243b8e6421e49aa38f5e7886e363c73b2346c1eeb4b256"},{"role":"pillow-64dcc0df8693dc24fb3a943a20dddac3a0f46219728660ca7fd5f2d8ce6026f3","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/IcoImagePlugin.py","bytes":12491,"sha256":"402a36f53a21d3c517f2f11c74201a21eba2752a256cf8999429d0e2b52ed924"},{"role":"pillow-6515046539274f6a8e1e1ec173fc26df1a6fd7ab5931578f794b87c8dffdcaf8","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/.dylibs/libfreetype.6.dylib","bytes":1201760,"sha256":"d1c29e49d5cae349b14fe702faae6c930c4a0b01e4ec39071f0e6b777f411a72"},{"role":"pillow-667f34cc46b1e417c031dac6bdb18460ada62bb08479c4800d5150b3b4a1512c","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/_binary.py","bytes":2550,"sha256":"a5c33a00bd381b182619e2df707d55d4164710dc08ad01f4bb1849eebd0720bd"},{"role":"pillow-6b13350ba8c12e374d9f869576456489b09ff32b3c6079b77e59ca4613858bc5","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/.dylibs/liblcms2.2.dylib","bytes":554928,"sha256":"62ac4640dc389c2cddd959dd3e98c97d114ed698a85b99bdeadb53fbebf52330"},{"role":"pillow-6d7c55c0f34852b6510e2b86f78af11abd848acbab306773fb4d6854b007c0a6","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/_imagingmath.cpython-39-darwin.so","bytes":90240,"sha256":"8da8837bbfe1e49eda3e2dace260d768bbade267d36e63f6e31506cb1aaf532a"},{"role":"pillow-6e93a70fbafbf55dafdfdce36b5fa54abe624c7a4de35d4a6caf4a4b6a9d213c","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/FitsImagePlugin.py","bytes":4644,"sha256":"fa80c99c01f5d7708ae6a3efc33f652fcd5f915d6095afed35fa8b72af332a0a"},{"role":"pillow-7382bc1881f616062f3f670a75c52ccd0bd8cec70777f964ea38fa0966a7958f","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/TgaImagePlugin.py","bytes":6980,"sha256":"daf0ec1537015011f0d55f34c2956fe2d8292c36cfafac951e2e85bdaa9fd076"},{"role":"pillow-74996685d752049801b51dc6802950c7493eab1c3b8dbc5bd3ff58fde6feb2d2","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/TiffImagePlugin.py","bytes":85029,"sha256":"20aed4af5df534dc89113fb0939d2dccb912c9ded32359704844b837fb71cb9c"},{"role":"pillow-780aa2cefed08d0ac39dc18f1bf6d94db29d70a889d81a40417b5bbf8b3fa00d","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/PcfFontFile.py","bytes":7147,"sha256":"34f650d1791b181f2e4e51aa82620f1a4c2e2cc601772903795baf160202ec95"},{"role":"pillow-796d3ba03d89857dcb815eae3eddf9c24b11d12ba8d77ce1fd8e4d700956b60a","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/ImageSequence.py","bytes":2200,"sha256":"831d84bf2c0f0448f1349ba30aa7696df026d81a72355dbf7f521a3b79e2b9bc"},{"role":"pillow-7a0c84f3b239e31e24f31ef11b9aa611ad190754db3f781769e0e1f3cca05bcf","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/FpxImagePlugin.py","bytes":7293,"sha256":"6977e0d1876f35e261c6a87e7fe7f6d83d4da1b43cb525428feb692c4d8f29f1"},{"role":"pillow-7b10d89d33291d203c123359ebc3eb6d0b51a2f89c3e16f3e0168f6753b9eea8","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/Image.py","bytes":148332,"sha256":"f7925e7e2d901487d960ec9f1cd0514f006dc2b9cd66c9f9a02b0b42c04b74af"},{"role":"pillow-7c13aa0718a8d212bbc6a0843ed0a6e9089f0da76b414cae5a6150c676c12601","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/ImtImagePlugin.py","bytes":2665,"sha256":"48be48aec1dc6e596dc6d5f8bff1d516162747a85a27400e77634785928c2266"},{"role":"pillow-7c168594ca10cba718c6f93ab303e03fa79563b03ae415bc5799d3b8c9a08da9","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/PpmImagePlugin.py","bytes":12370,"sha256":"40933e57ea1d57bc3ea6b03b0796cb45073291d0b877b389e4105b0af3cf2336"},{"role":"pillow-7e9fc21d5a5b3c47402f7a836d046b37a0910fe3ffa199cd714eab81494827c3","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/GdImageFile.py","bytes":2788,"sha256":"2cfe14c6fdd8da2bc6648c8e56e1896ab0c3552ef32ba17543a48d978c321ae4"},{"role":"pillow-860064e7f6a6d0ebb6bf41e154571f335e7bbe7b4c2b19fff07f826110a69f2b","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/_imagingcms.cpython-39-darwin.so","bytes":80944,"sha256":"54672ab97140939a98b9a07dccd0b9a921e3f7ae174b45d5d41e8fa7e0df1ee3"},{"role":"pillow-86a47c545a9b617a611e223c20fb040a5be6a630fbd2b0855abb6a766962d82d","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/ImageMode.py","bytes":2681,"sha256":"e723b1383019ee31b4dc3b1416bb7b7906b24ed22958f82f7f28655c35b072ff"},{"role":"pillow-8c54595d0f4482b8ccc52274a262814b7f92f5e6799ac2992b720bc8e024017d","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/DdsImagePlugin.py","bytes":18906,"sha256":"7e375f64afde42d529ffe6e3a119adfb9c20393e464e6be0e9a23e8ad721e26a"},{"role":"pillow-8e2c1f727276d30ced72fa67cb848772a9802162bec39b42a8df5359fd063a4c","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/__init__.py","bytes":2031,"sha256":"43828e12947b4bf5ec8f7d1fbceb2f47de311295f8294b15794c1a54fd5f53cd"},{"role":"pillow-918517ed4a2e5627119f7bbf61f359bac52fb0170b4e6f6eb0944de205857536","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/ImageFile.py","bytes":29334,"sha256":"1cb80aaa7e8af49e07967ca23c56544c07dcab15d88c4d3a7d978a3ba57e85ac"},{"role":"pillow-92c5c9f8bfd80a9b3fdbdf33c20721c8f1a371b3cd0e38409cd129d76782f0c4","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/ImageMorph.py","bytes":8563,"sha256":"4e8c179e4d50db05fd0175410d645142109f01b14e51618ca34d2fab8ca7f9f5"},{"role":"pillow-95226068d5c836f92fe03ce8c0c6d94d61b6f39c299892f160333cb585195a91","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/XpmImagePlugin.py","bytes":4400,"sha256":"8ed50a6af242630200b09689c12c7cbc9b31d684db0b2c1f0f178f10d980f77c"},{"role":"pillow-989ff83ad96a3b03e3c0b1815e79765442875e5e429b461a56a97712a928e8dd","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/PixarImagePlugin.py","bytes":1758,"sha256":"97fe06c017749804e72176096f09a6383536bcfef07b02eee8146f887081d842"},{"role":"pillow-9a08715d70d8c6ecc8117985d7e54cc463cb5cb2f569c653d338e2b4e803d3ff","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/PsdImagePlugin.py","bytes":8685,"sha256":"2269cd446e1500db361804d754407943ecb2d49b2473a5d1551b59622d9f00b8"},{"role":"pillow-a1a8fb620e31d49bb4992dcb78086010f06bc1f0080b8f31cd09aca4afc223ca","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/.dylibs/libwebpmux.3.dylib","bytes":106224,"sha256":"00a12c6d72deb17744785eeca9e206f3aebe26ebd2be55a09f9b0a1f80f5d8ac"},{"role":"pillow-a2e4b67f873c5e36163e934311d44b3f4e7c3cf96770efa1743c474a6ce2fa5f","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/ImageOps.py","bytes":25525,"sha256":"03af6a8edfa6c4323df77f3bcffe1c1c8fb0b47f3948b2ff10d4c8f4478e4062"},{"role":"pillow-a48e49d8c448ba9ed8af759c23f038265759ab30506ebf83362618955952b478","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/ImageTransform.py","bytes":3916,"sha256":"faa7a4ecfde5ccb75d717b7d716b79c3f2f5d491a9db2637009b4e7e62409037"},{"role":"pillow-a8ce402b0020e9252c06edc7daabbeaf654cee914276436a6a76040a01eedf12","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/ImageFilter.py","bytes":18671,"sha256":"3224e8c18f6689c8357527f06641315d204d3ebd9bff5d640c21ab78fe96f31e"},{"role":"pillow-b1c85790582d35a446c523519b2216b79a66de9b5fd5c00359edc7d760a8c1e5","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/MpoImagePlugin.py","bytes":6722,"sha256":"4b8e6ab7b39c63bac18d8970124d27526123e483aee73f0a54ba34eba5754411"},{"role":"pillow-b846a463b4eb057b25c226f14b66868b149df63876c9b049056ef811e7b47326","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/PcxImagePlugin.py","bytes":6224,"sha256":"d9daa78d18d22db8e6f0ea6e6f8b194613887582dd9f7cbb43f11357c12688e4"},{"role":"pillow-b989ccbf43ea94c528486e06b8844645356b2f1ea7743d5df40caf6d8cb089d0","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/XVThumbImagePlugin.py","bytes":2115,"sha256":"70949aa6405ab05b75d4ee97617c6a73203e9e3c40e410f7c0784d8fa542ec59"},{"role":"pillow-bb2e22ab7680c6603a9297d21384f4abf58b7e389665bd4fb8930e68705ed267","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/DcxImagePlugin.py","bytes":2145,"sha256":"0e1aac996ecc8e69d4493199f9292ff61cf55de5f75e8410a0097d1962c01046"},{"role":"pillow-bcabb11f3bbed31b2e553276f798ace728dec4a3c0ed0289cf5206c911a91020","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/ImageShow.py","bytes":10106,"sha256":"26ed3f0dbd81e3f9f7c8a255f6c0ec17bfc702072211d5e5aba235122c35613a"},{"role":"pillow-bd11b71a577da0a02d33180cb900a093cebe0c9f30d9047217b980f62b39a109","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/FontFile.py","bytes":3577,"sha256":"4adeccc4ee50fa86a408b5a7dd9ae0aed693df04ac9806abc66f0053e1bc3287"},{"role":"pillow-be642c1ea9450ce282148be926b64d711f1d35544e9a792b3af74f64e85fa78c","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/.dylibs/libwebp.7.dylib","bytes":496400,"sha256":"648729f8890370f9998ba7fc26df37eb3ae5d82d43d6f030d354c26591d78e25"},{"role":"pillow-bf1b53b6f0b85989e83fcd070e85aebc2c4f3813fde61a08e28ff4231a1d6e4c","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/_avif.cpython-39-darwin.so","bytes":73984,"sha256":"bde4d91675d95f4bf9a711934909ec936354e096408bc249a6e71025ca869d1c"},{"role":"pillow-c1890f3bd230930e9fd846aa9a89f39347ccc84d6cd7cb71066ed606d100bb32","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/JpegPresets.py","bytes":12379,"sha256":"967a961e8e032c81c8ba571d1e9d0d27b0967b11edf13df0e759082a52df9080"},{"role":"pillow-c1d506a7182be899c5ed5d92751068ec004e31849ee16f8099b56e2c4e322ab8","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/ImagePath.py","bytes":371,"sha256":"e72506e570948a5d4a2934c0ffc3e01a172683e9a7b9ef862b41704c19618f0e"},{"role":"pillow-c307060b0705b41820aa356b336aebcd8798cd942b6b6b731b03c25c2f6fca29","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/TiffTags.py","bytes":17082,"sha256":"fa06d72d9e6b9470fa72bc2d63a4e469f0e6dad6a695ce6ff1eec58d2f0f7088"},{"role":"pillow-c6c8c862f20b4961f6db216f0fb622ed883b5e08d26435c66332d995d2a67a6b","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/_deprecate.py","bytes":2034,"sha256":"25825f2607a6bde75c747307ebf4454c304b369e2f489a9dfa8df67b75b33653"},{"role":"pillow-c8adbb86efae341ff98f33378bae8e3be591fdf206df807f1c0835a5414b1fd3","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/.dylibs/libxcb.1.1.0.dylib","bytes":276528,"sha256":"53d7685a336ed4580b36197b7d91db3489370a4479c64dd06d7e2ba8c74bc370"},{"role":"pillow-c942dee12f44d1d0bf38470748cae581f4e442998d51d86fd8b051de8efad30a","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/PngImagePlugin.py","bytes":51117,"sha256":"8cf04da99e74b71147588b038a471d91e7817cb358d4fc53e70cdc3cc7267264"},{"role":"pillow-c9608d1f329b000e8ab650973c46511423ff37031d17e2a58e24acfa57be0a55","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/SunImagePlugin.py","bytes":4589,"sha256":"1ddc64864d29c69046c5884f25f0832f0b1870ed4a8f18eda6534c15889b22f9"},{"role":"pillow-cc6f62d365261a683029c258e09f50ebe99008aee7d44e1a9ab25250ad64c325","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/report.py","bytes":100,"sha256":"e0963af8853bb07d512ae45b3afcb57d4b74740a22efd157e2d609377a750d3d"},{"role":"pillow-ced923811c0bf54b9dd4e122dfa84641e0c693738b2b535f0c43bc62a198cbca","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/_version.py","bytes":87,"sha256":"670bf62ca5adeafdf64932f92bdb8decf75c2666610e5a242932e40c0ecacb5c"},{"role":"pillow-d007714c41bdeef76c3bde5bc541831354a9ab91ebf415dad8e604910b1fa681","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/PdfImagePlugin.py","bytes":9349,"sha256":"01b240d9fe2acc7f06d6895f9a4d7c4b3425731dd6b22a546037396dc47c5af9"},{"role":"pillow-d10fbcbf6b964ba8219ad61cc3def12875c8e7ad8512d73edf2166c6f64d04d7","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/_typing.py","bytes":1251,"sha256":"d4d01627b679f533fdf1c16ff6a1a904c8121dbc91e02001c8b8cc4516d26716"},{"role":"pillow-d30591a3866a85a3f471794dc3442263de9141b524c3b809bd93e3f40f0b2ae6","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/.dylibs/libpng16.16.dylib","bytes":359248,"sha256":"b6a1d4d9b231958ad6bb8061bced6875f74c8f13ecf9af1436411b9707fcef54"},{"role":"pillow-d37c442eb80029eae98a6cc8e51df8b9e5af68f0a4964f3e7d15f7410669f0e0","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/GbrImagePlugin.py","bytes":3006,"sha256":"e6dd147cbb9b4cf41cb830db69fc02efc38b47b22c0f9863a6f85467983ccf80"},{"role":"pillow-d3f84090b5839e7678d6b62713b03ac16eb0bce5aacd80e174d0bc40c5032a08","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/.dylibs/libbrotlicommon.1.1.0.dylib","bytes":200464,"sha256":"d3cda66b7afa08a1003ebcdc254a4cb332f91de5df5100a2fb6a8e77124a169b"},{"role":"pillow-d4aa56c6e2dc7d2637d41f2845872a9dabc9ed8c70d5af3c5fd9f2a1c5cfd3c9","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/IcnsImagePlugin.py","bytes":12949,"sha256":"aaf8be38fd20f02465365244fbee7facf95fcb12c52e548e8a5eba170e133305"},{"role":"pillow-d5bd2b94ab7d02937eda03e9cdf53069f9a3c38dae799122a60a79d31a084026","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/ImageWin.py","bytes":8085,"sha256":"2d3d39c3cfef4df46b0b79fd4bda4cd1335b5ebcd92c424794226297b5eff349"},{"role":"pillow-d5cc0f54f9f3fd61f6388ea7abc481bc5a7c81ff09ae1bc5c4794415360bd623","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/IptcImagePlugin.py","bytes":6719,"sha256":"dc1548fe811b144242fb29face6a79268a9ff1e74224b287f4de4541a9f2695f"},{"role":"pillow-d83b168689327574d3f23ddd9c688d04a02685e87d252aa594cfdca932150833","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/ImageMath.py","bytes":11919,"sha256":"5dab0cb208da0fda763996bb9da39da44002ab7c8997e4364464dfe31a3b0a03"},{"role":"pillow-d93bd3d598c59b684d2e09ffd7d71d290eb07d9ecef1265313918af875fc1223","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/features.py","bytes":11479,"sha256":"15fc9839b5496f36105177fc2ae46ea98ea4bc0f267762e8ac4f3593712e42bc"},{"role":"pillow-d9792694f730cdb810e58fc6755dfad8527892076c3140996a05349948b4723a","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/SgiImagePlugin.py","bytes":6389,"sha256":"dd097cf6cf2fc9c3568dcc49c0cc36f2292c57d623db15a828143a7390c75c18"},{"role":"pillow-d9b8cee1ee8542adb55ce798b275d0a671428efbcd36acb147afcaf4ff040c56","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/MpegImagePlugin.py","bytes":2010,"sha256":"83b05977dde45a9162e35486ff0285a22d3210fb22a08e248f8e5bd85fb756bc"},{"role":"pillow-dac5aeb0da6c6b24ed953cd8a2b1e0d2c7562e8f5f9c15ca4a94a7bf4dd9f96e","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/TarIO.py","bytes":1442,"sha256":"06a6140a10816fd17b4a1fae67cea2cf50eda32d83d286cdc069bae73d6b75cd"},{"role":"pillow-e2a64d35e501034e5e26eedb1f3bbe6556beebb7969d37ba720a9fe38b71dd95","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/ImageDraw.py","bytes":42845,"sha256":"127af472d0472819d21d504396a7086c80321e0563e596cb2feb3055bf2cf15a"},{"role":"pillow-e40083efe96b3f85e897560412ee7046e70448b932e78d3fce2fe738447f84fa","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/_imagingtk.cpython-39-darwin.so","bytes":70896,"sha256":"4598bc667df5683dbfe3f3b6fed31ae695fc25db6294fb2841f8f915ca44a0a9"},{"role":"pillow-e65080493a61a9e084363d3f1171b3fc74c066dcf77071d77e58b994d9993f10","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/McIdasImagePlugin.py","bytes":1877,"sha256":"6da388903f822087828011537fc928b3ddbc3ca06e094a9861adfcbb75844bff"},{"role":"pillow-e76dbc3c412daf15990a59c80e9f605403bf222a0e5b736c6e7b78939e08eb0c","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/ImImagePlugin.py","bytes":11567,"sha256":"c28e4e2f63c07105b63304642674be375eada19cd758bf798f1f4504cee5f689"},{"role":"pillow-e8c526bae8fe2fbf454f98e80d3b4ee7ffdf0c3872d858d451763ff9454cd95b","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/_util.py","bytes":635,"sha256":"13be89d562c07ba5e0e72356633b50c18cf1513fec47f550c4526eec86774b79"},{"role":"pillow-ea668216e05744b7033558ca6e32504cde8ac149dae0c26a2254189a9789f8fb","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/_imagingmorph.cpython-39-darwin.so","bytes":69584,"sha256":"c0e3189766a3601b3e2e3eb674719f0188e637c4839300bfa2fdd6ea0540a107"},{"role":"pillow-eb6a210f35cdf47ef01cf6b67a12424f5236dcc26deec1e054d030bc643ee437","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/ExifTags.py","bytes":9931,"sha256":"cd6ea4562902a2c8b2a02a3b27b47ad9ebc3de1a318ca3dc867561f29a3b0997"},{"role":"pillow-eb73aa6a2ec0e4f5601a55609c3630ad023798faf22a74a63f311bc3012c7152","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/.dylibs/libbrotlidec.1.1.0.dylib","bytes":104432,"sha256":"518913aa794a3a6757aa4d8b88568a64bad83e23415259aba1cf7d4c67fe2c7b"},{"role":"pillow-ecc16ff0e46f3a921bbd966a4fe10ecfee354138ccc64945a7c198cebc63adf8","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/XbmImagePlugin.py","bytes":2669,"sha256":"15de86543128ef79f2148080dd9df0e0b8e4c28656be11c1eab2829b9c95ae1a"},{"role":"pillow-ee4e1d1c7e39677adf67ef0232cb3c3dd3bd50091745d6cdc7e0af8ed157ffd4","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/.dylibs/libz.1.3.1.zlib-ng.dylib","bytes":159616,"sha256":"200c7f2e5efd543979a5682ad00898ce4e1a781f2ad918cb7b07c6824a2f8416"},{"role":"pillow-eeb76c94fcc79dbd7b5c13c9f5fda5df61186f20798be42ef287f6c2bf619c66","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/ImageEnhance.py","bytes":3627,"sha256":"e04961cff972cb12e6c741a4487af038098d2764e4a9540f1de8f31a285950c2"},{"role":"pillow-eff1aa7b26852d3b4389766444976bc87fc0f39c7254fc8f813f1a0ab20043ea","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/_webp.cpython-39-darwin.so","bytes":75264,"sha256":"ac6cb45e74dbd95bd3b9118b6b4db37b164efc12e283598129e02f4f2151dd40"},{"role":"pillow-f26257348b380000aac8b94c12e9bdc89debc21b9657db293479301bc4d38742","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/_imagingft.cpython-39-darwin.so","bytes":116400,"sha256":"e273a4dccf677c36d65326c1a222918b618074fcbfbb44b19f3e72dbb29e6817"},{"role":"pillow-f461ee487f93cdbd52522bd1ea466d8c1907f7a62713c1985ea67074cafb9035","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/.dylibs/libopenjp2.2.5.3.dylib","bytes":712320,"sha256":"c7793212755bff2d87de43d1b18bdc48163afca9448ac3bb76f5ab460a7bbf23"},{"role":"pillow-f65405d322205d3d8a6670f08100e73f741c45316fe0634126062064122a3979","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/EpsImagePlugin.py","bytes":16389,"sha256":"44e5b00afd3c6c2fc1e3578c7f60057bc516e991f8fd7435f31d76281fda40b3"},{"role":"pillow-fddd455e4b162bea49c9222768fe46a07aa9815ac1f9fba1dcbd5b1a1ac61d32","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/WmfImagePlugin.py","bytes":5243,"sha256":"6758731ae1c6b74f2d04bb3180157b65538b7503f2903318778446930d49f2bc"},{"role":"pillow-fe4a4c5824d7622c71de13642ad6f759ee92e0530300694e146ad17b3728081c","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/vendor/PIL/BufrStubImagePlugin.py","bytes":1730,"sha256":"252a838643cd3e7170d10733fa040997e0ff89208576d70bbcfca7b21289e163"},{"role":"settings-python","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/render_settings.py","bytes":36005,"sha256":"949566ca650a69e0e96e2e3de4f9e8be9e6c624de32f3a76723d2d1b8f7c6030"},{"role":"subtitle-python","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/render_subtitle_png.py","bytes":101798,"sha256":"3b6f3347665cf84f489def4cb1a2ddfcc94855831fdd7c11af774a973ae8cd6e"},{"role":"writer-control-python","runtimeRelativePath":"app/input/packages/dsh-local-media-drawing/writer_control.py","bytes":42478,"sha256":"e5768a9eb28a3066f9ad95604bf5c73fe83fec5bd710646f156d20a8cace6291"}],"runtime":{"bundledPython":{"role":"bundled-python","bytes":68816,"sha256":"9dc2566e636d2045153fcd456a745c2d1318ce94a0b3c6a0bb26884abb25cf9c"},"ffmpeg":{"role":"ffmpeg","bytes":9457376,"sha256":"5640ae6fc6f18dc95a871962e6c6c393daefa1fd83dbb42ab14a3248e4e3cafd"},"ffprobe":{"role":"ffprobe","bytes":9249216,"sha256":"b6b159c07ffa6357d2d99c3f62c864c36a6395a5fe221657f9eba9b4af321311"}}};
const need=(value,code='EDIT_INGEST_CONTRACT_INVALID')=>{if(!value)throw Object.assign(Error(code),{code});};
// Exercise byte reuse with a temporary synthetic input; no business media or Host.
function pins(check=async()=>{},tick=check){
 let fullReads=0,readBytes=0;
 const begin=media.indexOf('export function createVerifiedIngestPins(');
 const helper=begin<0?'':media.slice(media.lastIndexOf('async function ingestPinState(',begin),media.indexOf('/** Trusted binding',begin)).replace('export function','function');
 const at=media.indexOf('const verifyPin=async'),end=media.indexOf('    const remaining=',at);
 const prefix=media.includes('const verifiedPins=createVerifiedIngestPins();')?'const verifiedPins=createVerifiedIngestPins();':'';
 const phase={pinChecks:0,pinElapsedMs:0,pinBytesVerified:0,pinMemoHits:0};
 const run=vm.runInNewContext(helper+'\n'+prefix+media.slice(at,end)+'\nverifyPin;',{
  ...fs,constants,physicalPath,performance,Buffer,require:need,equal:isDeepStrictEqual,stableJson:JSON.stringify,
  check,tick,phase,verifyIngestPin:async(...args)=>{fullReads++;const n=await verifyIngestPin(...args);readBytes+=n;return n;}
 });
 return {run,phase,counts:()=>({fullReads,readBytes})};
}
const pin=()=>({path:ownPath,bytes:ownBytes.length,sha256:sha(ownBytes)});
test('unchanged source/runtime pin is fully read once within the same ingest verification',async()=>{
 let checks=0;const f=pins(async()=>{checks++;});
 for(let i=0;i<5;i++)assert.equal(await f.run(pin()),ownBytes.length);
 console.log(JSON.stringify({case:'same-bytes-five-passes',...f.counts(),authorityChecks:checks}));
 assert.equal(f.counts().fullReads,1);assert.equal(f.counts().readBytes,ownBytes.length);
 assert.ok(checks>=10,'each reuse still checks current authority at both boundaries');
});
test('same-size changed file invalidates its old digest and can only pass with new bytes',async()=>{
 const f=pins();await f.run(pin());const changed=Buffer.from(ownBytes);changed[changed.length-1]^=1;
 try{await fs.writeFile(ownPath,changed);await assert.rejects(f.run(pin()));await f.run({...pin(),sha256:sha(changed)});assert.equal(f.counts().fullReads,3);}
 finally{await fs.writeFile(ownPath,ownBytes);}
});
test('a changed expected pin cannot reuse a successful byte proof',async()=>{
 const f=pins();await f.run(pin());await assert.rejects(f.run({...pin(),sha256:'0'.repeat(64)}));
});
test('revocation invalidates a memo and never suppresses caller checks',async()=>{
 let denied=false;const f=pins(async()=>{if(denied)throw Error('REVOKED');});await f.run(pin());denied=true;
 await assert.rejects(f.run(pin()),/REVOKED/);denied=false;await f.run(pin());assert.equal(f.counts().fullReads,2);
});
test('cancellation during a full read rejects without retaining a proof',async()=>{
 let cancel=true;const f=pins(async()=>{},async()=>{if(cancel&&f.counts().fullReads>0)throw Error('CANCELLED');});
 await assert.rejects(f.run(pin()),/CANCELLED/);cancel=false;await f.run(pin());assert.equal(f.counts().fullReads,2);
});
test('separate concurrent operations and fresh build instances do not share authority or proofs',async()=>{
 const bad=pins(async()=>{throw Error('CANCELLED');}),good=pins();
 const outcomes=await Promise.allSettled([bad.run(pin()),good.run(pin())]);
 assert.equal(outcomes[0].status,'rejected');assert.equal(outcomes[1].status,'fulfilled');
 const next=pins();await next.run(pin());assert.equal(next.counts().fullReads,1);
});
test('a 145-frame source normalized to 146 frames reuses its verified working clock',async t=>{
 const {spawnSync}=await import('node:child_process');
 const {createMediaIngest}=await import('../../app/input/packages/dsh-local-media-drawing/media-ingest.mjs');
 const {createWriterControl}=await import('../../app/input/packages/dsh-local-media-drawing/writer-control.mjs');
 const local=await fs.realpath(await fs.mkdtemp(join(tmpdir(),'ingest-normalized-clock-')));
 t.after(()=>fs.rm(local,{recursive:true,force:true}));
 const {binding}=await completeIngestBinding();
 const memberRoot=join(local,'member'),path=join(local,'source.mp4');
 await fs.mkdir(memberRoot,{mode:0o700});
 const sample=join(root,'app/input/packages/dsh-local-media-drawing/samples/user-portrait-static-1x1.mp4');
 const encoded=spawnSync(binding.runtime.ffmpeg.path,['-v','error','-nostdin','-stream_loop','3','-i',sample,
  '-map','0:v:0','-map','0:a:0','-vf','fps=24,trim=end_frame=145,scale=96:96','-af','aresample=32000,atrim=end_sample=194560,asetpts=N/SR/TB',
  '-c:v','libopenh264','-pix_fmt','yuv420p','-c:a','aac','-ac','2',path],{encoding:'utf8',timeout:30000});
 assert.equal(encoded.status,0,encoded.stderr);
 const service=createMediaIngest(binding,{writerControl:createWriterControl(binding)});
 const options={memberRoot,ownerKey:'test-member',operationId:'clock-normalization',signal:new AbortController().signal,assertCurrent:async()=>{}};
 const source={kind:'video',path,sha256:sha(await fs.readFile(path))};
 const ingest=await service.prepare(source,{...options,durationSeconds:6.041667});
 assert.equal(ingest.normalization.receipt.sourceClockEvidence.frameCount,145);
 assert.equal(ingest.clock.frameCount,146);
 assert.equal(ingest.clock.durationSeconds,146/24);
 const runRoot=join(memberRoot,'ingest-runs'),before=await fs.readdir(runRoot);
 assert.deepEqual(await service.verify(ingest,{...options,durationSeconds:ingest.clock.durationSeconds}),ingest);
 assert.deepEqual(await fs.readdir(runRoot),before,'same verified working clock should not repeat full ingest checks');
 const altered=structuredClone(ingest);altered.clock.frameCount--;
 await assert.rejects(service.verify(altered,{...options,durationSeconds:ingest.clock.durationSeconds}),{code:'EDIT_INGEST_CONTRACT_INVALID'});
});

test('historical producer remains part of the completed measurement memo key',()=>{
 const keyDefinition=media.slice(media.indexOf('    const verificationKey='),media.indexOf('    const previous=verified;'));
 const key=producer=>vm.runInNewContext(keyDefinition+'\nverificationKey',{memberRoot:'/member',verificationRequest:{implementation:{sha256:producer}}})({same:'bytes'},5);
 assert.notEqual(JSON.stringify(key('old-build')),JSON.stringify(key('new-build')));
});
function accessFixture(){
 let calls=0,denied=false,changed=false;
 const gate=Promise.withResolvers(),entered=Promise.withResolvers();
 const version={version:1,status:'COMPLETED',artifactPublication:{same:'proof'},receipt:{output_root:'/run'}},workRecord={workId:'w',cwd:'/cwd',task:{sessionId:'s',taskId:'t'},grants:{},versions:[version]};
 const state={works:{w:workRecord}},auth={ownerKey:'owner',check(){if(denied)throw Error('REVOKED');},store:{async readAuthority(){return state;}},publications:new Map(),bindings:{async assertReportSource(){auth.check();}}};
 const start=work.indexOf('  function makeAccess('),end=work.indexOf('  async function accessForSession(',start);
 const make=vm.runInNewContext(work.slice(start,end)+'\nmakeAccess;',{
  structuredClone,canonical:JSON.stringify,digest:JSON.stringify,grantChanges:new Map(),executionWorkspace:w=>w.cwd,
  fail:code=>{throw Error(code);},authorize:()=>auth.check(),
  verifyRenderFacts:async()=>{calls++;entered.resolve();await gate.promise;auth.check();if(changed)throw Error('FILE_CHANGED');auth.publications.set('/run',{renderFacts:{check(){auth.check();if(changed)throw Error('FILE_CHANGED');}}});return {request:{same:'request'}};}
 });
 const access=make(auth,workRecord,version,{artifacts:false});
 return {access,gate,entered,deny:()=>{denied=true;},change:()=>{changed=true;},calls:()=>calls};
}
test('concurrent read authorities share one in-flight publication verification for this access',async()=>{
 const f=accessFixture(),a=f.access.assertCurrent();await f.entered.promise;
 const b=f.access.assertCurrent();await new Promise(r=>setImmediate(r));f.gate.resolve();await Promise.all([a,b]);
 assert.equal(f.calls(),1);await f.access.assertCurrent();assert.equal(f.calls(),1);
});
test('revocation during concurrent verification rejects every waiter',async()=>{
 const f=accessFixture(),a=f.access.assertCurrent();a.catch(()=>{});await f.entered.promise;
 const b=f.access.assertCurrent();b.catch(()=>{});f.deny();f.gate.resolve();
 for(const result of await Promise.allSettled([a,b])){assert.equal(result.status,'rejected');assert.match(result.reason.message,/REVOKED/);}
});
test('completed publication memo continues to reject evidence drift',async()=>{
 const f=accessFixture();f.gate.resolve();await f.access.assertCurrent();f.change();await assert.rejects(f.access.assertCurrent(),/FILE_CHANGED/);
});
function writerBuild(){
 let reads=0;
 const begin=media.indexOf('async function ingestPinState('),end=media.indexOf('/** Trusted binding',begin);
 const helper=begin<0?'':media.slice(begin,end).replace('export function','function');
 const config={implementation:{files:[pin()]},runtime:{ffmpeg:{path:ownPath,sha256:sha(ownBytes)}}};
 const start=writer.indexOf(' const verifyBuildPin='),stop=writer.indexOf(' async function launch(',start);
 const oldStart=writer.indexOf('async function verifyImplementation('),oldEnd=writer.indexOf("const scope=",oldStart);
 const body=start<0?writer.slice(oldStart,oldEnd)+'\n(check,tick)=>verifyImplementation(config,check,tick)':writer.slice(start,stop)+'\nverifyImplementation';
 const run=vm.runInNewContext(helper+'\n'+body,{...fs,constants,physicalPath,config,require:need,equal:isDeepStrictEqual,stableJson:JSON.stringify,
  verifyIngestPin:async(...args)=>{reads++;return verifyIngestPin(...args);}});
 return {run,reads:()=>reads};
}
test('writer frozen build reuses implementation/runtime overlap and later identical checks',async()=>{
 const f=writerBuild();let checks=0;const check=async()=>{checks++;};
 await f.run(check,async()=>{});await f.run(check,async()=>{});assert.equal(f.reads(),1);assert.ok(checks>=8);
});
test('writer build instance is fresh, and revocation clears reusable byte proofs',async()=>{
 const f=writerBuild();await f.run(async()=>{},async()=>{});
 await assert.rejects(f.run(async()=>{throw Error('REVOKED');},async()=>{}),/REVOKED/);
 await f.run(async()=>{},async()=>{});assert.equal(f.reads(),2);
 const next=writerBuild();await next.run(async()=>{},async()=>{});assert.equal(next.reads(),1);
});
test('writer reuse rejects changed same-size runtime bytes',async()=>{
 const f=writerBuild();await f.run(async()=>{},async()=>{});const changed=Buffer.from(ownBytes);changed[changed.length-1]^=1;
 try{await fs.writeFile(ownPath,changed);await assert.rejects(f.run(async()=>{},async()=>{}));}
 finally{await fs.writeFile(ownPath,ownBytes);}
});
// Run the existing non-mutating watcher and Host callback regressions verbatim,
// changing only their source-file location to the assigned candidate.
for(const [name,file] of [['work-action-watch','app/input/packages/dsh-delivery-results/lib/work-service.js'],['media-host-tick','app/video-settings.mjs']]){
 const existing=await fs.readFile(join(root,'tests/migration',name+'.test.mjs'),'utf8');
 const expression="new URL('../../"+file+"',import.meta.url)";assert.ok(existing.includes(expression));
 const relocated=existing.replace(expression,JSON.stringify(join(root,file))).replace(/from (['"])(\.\.\/\.\.\/[^'"]+)\1/g,(_match,quote,relative)=>
  'from '+quote+pathToFileURL(resolve(root,'tests/migration',relative)).href+quote);
 await import('data:text/javascript;base64,'+Buffer.from(relocated).toString('base64'));
}

// Uses the declared complete closure and the existing assembled dependency runtime.
// Only selected worker/Pillow files are copied into this test's ordinary temporary
// fixture; no App, profile, user material, media subprocess or provider is run.
test('complete JS ingest request reaches real Python writer READY with all declared roles',async t=>{
 const protocolFixture=await fs.realpath(await fs.mkdtemp(join(tmpdir(),'r68-ingest-contract-')));
 t.after(()=>fs.rm(protocolFixture,{recursive:true,force:true}));
 const sourcePath=join(protocolFixture,'source.fixture');await fs.writeFile(sourcePath,ownBytes);
 const {spawnSync}=await import('node:child_process');
 const {createMediaIngest}=await import('../../app/input/packages/dsh-local-media-drawing/media-ingest.mjs');
 const {createWriterControl}=await import('../../app/input/packages/dsh-local-media-drawing/writer-control.mjs');
 const {binding,roles}=await completeIngestBinding(protocolFixture);
 const stop=Error('TEST_STOP_AFTER_REAL_READY');let child;
 const control=createWriterControl(binding,{runProcess:async(executable,argv)=>{
  const script=`import copy,json,sys,time,types,os
from pathlib import Path
sys.path.insert(0,str(Path(sys.argv[1]).parent))
import writer_control as w
q=json.loads(Path(sys.argv[2]).read_text()); budget={'deadline':time.monotonic()+120}
b=w.validate(q,budget)
import dialogue_plan
w.ingest.check_pins(b,budget)
# Negative cases use the same production check, never a test-maintained role list.
for kind in ('missing','extra','hash','path','origin'):
 v=copy.deepcopy(b); rows=v['implementation']['files']; dialogue=next(x for x in rows if x['role']=='dialogue-plan-python')
 if kind=='missing': rows.remove(dialogue)
 if kind=='extra': rows.append({**dialogue,'role':'unexpected-python'})
 if kind=='hash': dialogue['sha256']='0'*64
 if kind=='path': dialogue['path']=next(x['path'] for x in rows if x['role']=='ingest-python')
 if kind=='origin': sys.modules['dialogue_plan']=types.SimpleNamespace(__file__=sys.argv[1])
 v['implementation']['sha256']=w.ingest.identity({'schemaVersion':1,'files':sorted([{'role':x['role'],'sha256':x['sha256']} for x in rows],key=lambda x:x['role'])})['sha256']
 try:
  w.ingest.check_pins(v,budget)
  raise AssertionError('accepted '+kind)
 except ValueError: pass
 finally: sys.modules['dialogue_plan']=dialogue_plan
with w.opened(b,budget) as ctx:
 marker,_=w.read_leaf(ctx,'state.json')
 w.need(marker=={'protocolVersion':1,'bindingSha256':ctx['bindingSha256'],'phase':'PREPARED'},w.UNKNOWN)
 w.ready(ctx,3)
print(json.dumps({'roles':len(b['implementation']['files']),'ready':True,'negativeCases':5,'mediaWorkerRun':False}))
`;
  child=spawnSync(executable,['-I','-B','-c',script,argv[2],argv[argv.indexOf('--request')+1]],{
   encoding:'utf8',stdio:['pipe','pipe','pipe','pipe'],env:{...process.env,verify_deps_before_run:''},timeout:120000});
  throw stop;
 }});
 const member=join(protocolFixture,'complete-member');await fs.mkdir(member,{mode:0o700});
 const ingest=createMediaIngest(binding,{writerControl:control});
 await assert.rejects(ingest.prepare({kind:'video',path:sourcePath,sha256:sha(ownBytes)},
  {memberRoot:member,ownerKey:'test-member',operationId:'test-complete-roles',durationSeconds:1,signal:new AbortController().signal,assertCurrent:async()=>{}}),e=>e===stop);
 assert.ok(child,'real JS request must reach the writer process boundary');
 assert.equal(child.status,0,child.stderr);
 assert.equal(JSON.parse(child.stdout).roles,roles.length);
 assert.equal(JSON.parse(child.output[3]).status,'WRITER_READY');
 console.log(child.stdout.trim());
});

function writerContinuationScript(){
 return String.raw`import sys,os,json,time,copy,hashlib,tempfile,fcntl
from pathlib import Path
sys.path.insert(0,sys.argv[1]);import writer_control as w
base=Path(tempfile.mkdtemp(prefix='original-writer-',dir=sys.argv[2]));(base/'ingest-runs').mkdir(mode=0o700);root=base/'ingest-runs'/'original';root.mkdir(mode=0o700)
for p in (root/'tmp',root/'.writer-control',base/'writer-records'):p.mkdir(mode=0o700)
lock=root/'.writer-control/writer.lock';lock.write_bytes(b'');lock.chmod(0o600)
def save(p,v,raw=False):
 p.write_bytes(v if raw else w.encode(v));p.chmod(0o600);return {'path':str(p),'bytes':p.stat().st_size,'sha256':hashlib.sha256(p.read_bytes()).hexdigest()}
def ref(p,d=False):
 x=p.stat();return {**w.describe(x),**({} if d else {'nlink':x.st_nlink})}
old={'runNonce':'a'*64,'operationId':'original-op','ownerKey':'original-owner','uid':os.geteuid(),'runRoot':str(root),'root':ref(root,True),'tmp':ref(root/'tmp',True),'control':ref(root/'.writer-control',True),'lock':ref(lock),
 'runtime':{'bundledPython':{'path':str(root/'python'),'bytes':1,'sha256':'1'*64}}}
# Use the original complete role metadata with only the historical ingest pin.
# These are evidence fixtures; no historical executable is run or copied.
import re
closure=(Path(sys.argv[1])/'ingest-closure.mjs').read_text()
rows=json.loads(re.search(r'const ROLES = (.*);',closure).group(1))
history=json.loads(${JSON.stringify(JSON.stringify(HISTORICAL_INGEST))})
old_files=[{'role':r['role'],'path':str(root/r['role']),'bytes':r['bytes'],'sha256':r['sha256']} for r in history['files']]
old['runtime']={key:{'path':next(r['path'] for r in old_files if r['role']==v['role']),'bytes':v['bytes'],'sha256':v['sha256']} for key,v in history['runtime'].items()}
old['implementation']={'files':old_files,'sha256':w.ingest.identity({'schemaVersion':1,'files':[{'role':r['role'],'sha256':r['sha256']} for r in sorted(old_files,key=lambda r:r['role'])]})['sha256']}
assert old['implementation']['sha256']=='40da41397ef08b1a991ac805318d668579d0554a7d994bb5c03eb1e39c9de0a8'
worker={'execution':{'budgetMs':60000,'remainingTimeoutMs':50000},'originalSource':{'path':str(root/'source'),'sha256':'5'*64},'runtime':old['runtime'],'implementation':old['implementation'],'policy':{},'cacheRoot':str(root/'cache')}
old['worker']={'kind':'ingest','request':save(root/'ingest-request.json',worker)}
record_id=hashlib.sha256(w.encode({'ownerKey':old['ownerKey'],'operationId':old['operationId'],'kind':'ingest'})).hexdigest();record=base/'writer-records'/record_id;record.mkdir(mode=0o700)
digest=w.bound_hash(old);launch={'schemaVersion':1,'protocolVersion':1,'action':'launch','binding':old,'execution':worker['execution'],'readySha256':None}
files={'prepared':save(record/'prepared.json',{'protocolVersion':1,'bindingSha256':digest,'binding':old,'workerExecution':worker['execution']}),'launch':save(root/'.writer-control/launch-request.json',launch),'worker':old['worker']['request']}
stdout={'protocolVersion':1,'status':'WRITER_CONTROL_FAILED','requestSha256':files['launch']['sha256'],'code':'EDIT_WRITER_CONTROL_INVALID','retryable':False,'scratchDisposition':'RETAINED_NOT_PROVEN','failureType':'ValueError'}
files['stdout']=save(root/'stdout.bin',w.encode(stdout)+b'\n',True)
pc={'directChildReaped':True,'closeObserved':True,'writerTree':'NOT_PROVEN'}
outcome={'protocolVersion':1,'bindingSha256':digest,'readyAccepted':False,'exitCode':2,'signal':None,'error':stdout['code'],'secondary':[{'stage':'terminal-control','code':'EDIT_WRITER_UNKNOWN'}],'processControl':pc,'cleanupEligible':False}
files['outcome']=save(record/'outcome.json',outcome)
process={'argv':[old['runtime']['bundledPython']['path'],'-I','-B',str(root/'draw-python'),'writer-control','--request',files['launch']['path'],'--request-sha256',files['launch']['sha256'],'--ready-fd','3'],
 'exitCode':2,'signal':None,'error':stdout['code'],'ready':{'completed':False},'stdoutBytes':files['stdout']['bytes'],'requestSha256':files['worker']['sha256'],'processControl':pc,
 'writerControl':{'recordId':record_id,'bindingSha256':digest,'readySha256':None,'cleanupEligible':False}}
files['process']=save(root/'process.json',process)
marker={'protocolVersion':1,'bindingSha256':digest,'phase':'PREPARED'};save(root/'.writer-control/state.json',marker)
b=copy.deepcopy(old)
b['implementation']['files']=[{'role':r['role'],'path':str(root/r['role']),'bytes':r['bytes'],'sha256':r['sha256']} for r in rows]
b['implementation']['sha256']=w.ingest.identity({'schemaVersion':1,'files':[{'role':r['role'],'sha256':r['sha256']} for r in sorted(b['implementation']['files'],key=lambda r:r['role'])]})['sha256']
b['runtime']={key:{k:r[k] for k in ('path','bytes','sha256')} for key,role in (('ffmpeg','ffmpeg'),('ffprobe','ffprobe'),('bundledPython','bundled-python')) for r in b['implementation']['files'] if r['role']==role}
successor={**worker,'implementation':b['implementation'],'runtime':b['runtime']};b['worker']['request']=save(root/'ingest-continuation-request.json',successor)
q={'binding':b,'previous':{'recordId':record_id,'recordPath':str(record),'files':files}}
save(root/'.writer-control/continuation-request.json',q)
budget={'deadline':time.monotonic()+120}
if len(sys.argv)>3 and sys.argv[3]=='prepare-only':
 (root/'.writer-control/continuation-request.json').unlink() # this temporary fixture has not executed a successor
 print(json.dumps({'root':str(root),'recordRoot':str(base/'writer-records'),'binding':b,'request':q}));sys.exit(0)
assert callable(getattr(w,'continue_prepared',None)), 'original writer has no safe continuation'
before={x['path']:Path(x['path']).read_bytes() for x in files.values()};before[str(root/'.writer-control/state.json')]=(root/'.writer-control/state.json').read_bytes()
# Rebind all dependent fixture receipts, so these reach the original layered
# consumer rather than merely failing an unchanged outer file hash.
original_values={k:json.loads(Path(v['path']).read_bytes()) for k,v in files.items()}
negative_cases=('old-runtime-size','old-runtime-sha','old-runtime-path','old-runtime-new-media',
 'old-graph-size','old-graph-path','old-graph-extra','other-role-size','old-python-size',
 'old-worker-runtime','old-worker-graph','new-media-size','new-media-sha','new-runtime-graph','new-duplicate-role','bundled-python',
 'cross-owner','cross-operation') + tuple(layer+'-'+role+'-'+field for layer in ('old','new') for role in ('editing-python','settings-python','subtitle-python') for field in ('bytes','sha256','path'))  + ('new-added-role-size','new-added-role-sha','new-added-role-dropped','new-added-role-extra')  + tuple('new-'+role+'-'+field for role in ('cover-profile-json','cover-renderer-python','dependencies-json','draw-python','font-resources-python') for field in ('bytes','sha256'))
for mutation in negative_cases:
 vals=copy.deepcopy(original_values);prior=vals['prepared']['binding'];v=copy.deepcopy(q)
 oldrow=next(r for r in prior['implementation']['files'] if r['role']=='ffmpeg')
 newrow=next(r for r in v['binding']['implementation']['files'] if r['role']=='ffmpeg')
 if mutation=='old-runtime-size':prior['runtime']['ffmpeg']['bytes']+=1
 if mutation=='old-runtime-sha':prior['runtime']['ffmpeg']['sha256']='0'*64
 if mutation=='old-runtime-path':prior['runtime']['ffmpeg']['path']+='-other'
 if mutation=='old-runtime-new-media':prior['runtime']['ffmpeg']=copy.deepcopy(b['runtime']['ffmpeg'])
 if mutation=='old-graph-size':oldrow['bytes']+=1
 if mutation=='old-graph-path':oldrow['path']+='-other'
 if mutation=='old-graph-extra':prior['implementation']['files'].append({**oldrow,'role':'extra-native'})
 if mutation=='other-role-size':next(r for r in prior['implementation']['files'] if r['role']=='draw-python')['bytes']+=1
 if mutation=='old-python-size':next(r for r in prior['implementation']['files'] if r['role']=='writer-control-python')['bytes']+=1
 if mutation=='bundled-python':prior['runtime']['bundledPython']['bytes']+=1
 if mutation=='new-media-size':newrow['bytes']+=1;v['binding']['runtime']['ffmpeg']['bytes']+=1
 if mutation=='new-media-sha':newrow['sha256']='0'*64;v['binding']['runtime']['ffmpeg']['sha256']='0'*64
 if mutation=='new-runtime-graph':v['binding']['runtime']['ffmpeg']['bytes']+=1
 if mutation=='new-duplicate-role':v['binding']['implementation']['files'].append(copy.deepcopy(newrow))
 if mutation=='cross-owner':v['binding']['ownerKey']+='-other'
 if mutation=='cross-operation':v['binding']['operationId']+='-other'
 if mutation.startswith('new-added-role-'):
  rows=v['binding']['implementation']['files']
  index=next(i for i,r in enumerate(rows) if r['role']=='media-resources-python')
  if mutation=='new-added-role-size':rows[index]['bytes']+=1
  if mutation=='new-added-role-sha':rows[index]['sha256']='0'*64
  if mutation=='new-added-role-dropped':rows.pop(index)
  if mutation=='new-added-role-extra':rows.append({**rows[index],'role':'media-resources-python-extra'})
 for role in ('cover-profile-json','cover-renderer-python','dependencies-json','draw-python','font-resources-python'):
  for field in ('bytes','sha256'):
   if mutation=='new-'+role+'-'+field:
    row=next(r for r in v['binding']['implementation']['files'] if r['role']==role)
    row[field]=row[field]+1 if field=='bytes' else '0'*64
 for layer,graph in [('old',prior),('new',v['binding'])]:
  for role in ('editing-python','settings-python','subtitle-python'):
   row=next(r for r in graph['implementation']['files'] if r['role']==role)
   for field in ('bytes','sha256','path'):
    if mutation==layer+'-'+role+'-'+field:
     row[field]=row[field]+1 if field=='bytes' else ('0'*64 if field=='sha256' else row[field]+'-other')
 vals['worker']['runtime']=copy.deepcopy(prior['runtime']);vals['worker']['implementation']=copy.deepcopy(prior['implementation'])
 if mutation=='old-worker-runtime':vals['worker']['runtime']['ffmpeg']=copy.deepcopy(b['runtime']['ffmpeg'])
 if mutation=='old-worker-graph':vals['worker']['implementation']=copy.deepcopy(b['implementation'])
 changed={'worker':save(root/'ingest-request.json',vals['worker'])}
 prior['worker']['request']=changed['worker'];prior_digest=w.bound_hash(prior)
 vals['prepared']['bindingSha256']=prior_digest
 changed['prepared']=save(record/'prepared.json',vals['prepared'])
 vals['launch']['binding']=prior;changed['launch']=save(root/'.writer-control/launch-request.json',vals['launch'])
 vals['stdout']['requestSha256']=changed['launch']['sha256'];changed['stdout']=save(root/'stdout.bin',w.encode(vals['stdout'])+b'\n',True)
 vals['outcome']['bindingSha256']=prior_digest;changed['outcome']=save(record/'outcome.json',vals['outcome'])
 vals['process']['argv'][vals['process']['argv'].index('--request-sha256')+1]=changed['launch']['sha256']
 vals['process']['requestSha256']=changed['worker']['sha256'];vals['process']['stdoutBytes']=changed['stdout']['bytes']
 vals['process']['writerControl']['bindingSha256']=prior_digest;changed['process']=save(root/'process.json',vals['process'])
 v['previous']['files']=changed;save(root/'.writer-control/state.json',{'protocolVersion':1,'bindingSha256':prior_digest,'phase':'PREPARED'})
 save(root/'.writer-control/continuation-request.json',v)
 try:
  with w.opened(v['binding'],budget) as c:w.continue_prepared(c,v)
  raise AssertionError('accepted layered mismatch '+mutation)
 except ValueError as e:assert str(e)==w.UNKNOWN,(mutation,str(e))
 assert not (root/'.writer-control/unknown.json').exists(),mutation
 for name,raw in before.items():Path(name).write_bytes(raw)
save(root/'.writer-control/continuation-request.json',q)
print(json.dumps({'layeredRejectionCases':list(negative_cases),'historyReboundBeforeConsumer':True,'noReadyOrWorker':True}))
# A busy same inode cannot be replaced with a new lock or another run root.
with w.opened(old,budget):
 try:
  with w.opened(b,budget):raise AssertionError('accepted busy original lock')
 except ValueError as e:assert str(e)==w.BUSY
for mutation in ('stdout','inode','accepted','request-bytes','worker-path'):
 v=copy.deepcopy(q)
 if mutation=='stdout':v['previous']['files']['stdout']['sha256']='0'*64
 if mutation=='inode':v['binding']['lock']['ino']+=1
 if mutation=='accepted':save(record/'accepted.json',{'unexpected':True})
 if mutation=='worker-path':v['binding']['worker']['request']['path']=str(root/'ingest-request.json')
 save(root/'.writer-control/continuation-request.json',v if mutation!='request-bytes' else {'different':True})
 try:
  with w.opened(v['binding'],budget) as c:w.continue_prepared(c,v);raise AssertionError('accepted '+mutation)
 except (ValueError,FileExistsError):pass
 if mutation=='accepted':(record/'accepted.json').unlink() # fixture negative only
save(root/'.writer-control/continuation-request.json',q)
with w.opened(b,budget) as c:
 w.continue_prepared(c,q)
 assert c['continuation'] is True
 assert w.read_leaf(c,'state.json')[0]['phase']=='PREPARED'
 try:
  with w.opened(b,budget):raise AssertionError('must retain original FD through dispatch')
 except ValueError as e:assert str(e)==w.BUSY
for name,raw in before.items():assert Path(name).read_bytes()==raw
with w.opened(old,budget) as c:
 assert 'unknown.json' in os.listdir(c['control']) # exact old launch guard
with w.opened(b,budget) as c:
 try:w.continue_prepared(c,q);raise AssertionError('second continuation')
 except (ValueError,FileExistsError):pass
print(json.dumps({'sameLock':True,'oldReceiptsUnchanged':True,'delayedLaunchFenced':True,'workerRun':False}))
`;

}
test('original writer continuation holds the same physical lock and fences delayed launch without changing old receipts',async t=>{
 const {spawnSync}=await import('node:child_process');
 const local=await fs.realpath(await fs.mkdtemp(join(tmpdir(),'r68-writer-continuation-')));t.after(()=>fs.rm(local,{recursive:true,force:true}));
 const py='/Library/Developer/CommandLineTools/Library/Frameworks/Python3.framework/Versions/3.9/bin/python3.9';
 const script=writerContinuationScript(); // This first fixture deliberately stops before READY/worker dispatch. The busy
 // nested open is the expected terminal signal, not successful media execution.
 const run=spawnSync(py,['-I','-B','-c',script,join(root,'app/input/packages/dsh-local-media-drawing'),local],{encoding:'utf8',env:{...process.env,verify_deps_before_run:''}});
 assert.equal(run.status,0,run.stdout+'\n'+run.stderr);
});


test('Host continuation reads only the selected original history and refuses a consumed or forged record without dispatch',async t=>{
 const {spawnSync}=await import('node:child_process');
 const {createWriterControl}=await import('../../app/input/packages/dsh-local-media-drawing/writer-control.mjs');
 const local=await fs.realpath(await fs.mkdtemp(join(tmpdir(),'r68-writer-host-')));t.after(()=>fs.rm(local,{recursive:true,force:true}));
 const py='/Library/Developer/CommandLineTools/Library/Frameworks/Python3.framework/Versions/3.9/bin/python3.9';
 const made=spawnSync(py,['-I','-B','-c',writerContinuationScript(),join(root,'app/input/packages/dsh-local-media-drawing'),local,'prepare-only'],{encoding:'utf8',env:{...process.env,verify_deps_before_run:''}});
 assert.equal(made.status,0,made.stderr);const f=JSON.parse(made.stdout);let runs=0;
 const control=createWriterControl({runtime:f.binding.runtime,implementation:f.binding.implementation},{runProcess:async()=>{runs++;throw Error('must not dispatch');}});
 const options={recordRoot:f.recordRoot,ownerKey:f.binding.ownerKey,operationId:f.binding.operationId,check:async()=>{}};
 const before=await Promise.all(Object.values(f.request.previous.files).map(async pin=>[pin.path,await fs.readFile(pin.path)]));
 const selected=await control.inspectContinuation(options);assert.deepEqual(selected.previous,f.request.previous);
 assert.equal(selected.binding.runRoot,f.root);assert.equal(runs,0);
 await assert.rejects(control.inspectContinuation({...options,operationId:'different-original'}));
 for(const pin of Object.values(f.request.previous.files)){
  const bytes=await fs.readFile(pin.path);await fs.writeFile(pin.path,Buffer.from('{}'));
  await assert.rejects(control.inspectContinuation(options));await fs.writeFile(pin.path,bytes);
 }
 const consumed=join(f.root,'.writer-control/continuation-request.json');await fs.writeFile(consumed,'{}',{mode:0o600});
 await assert.rejects(control.inspectContinuation(options));assert.equal(runs,0);
 for(const [path,bytes] of before)assert.deepEqual(await fs.readFile(path),bytes);
});

async function completeIngestBinding(protocolFixture){
 const resources=process.env.HUIZUO_INGEST_TEST_ENTRY
  ?? (process.env.HUIZUO_FONT_CATALOG_RESOURCE_ROOT ? resolve(process.env.HUIZUO_FONT_CATALOG_RESOURCE_ROOT,'../../../..') : undefined);
 assert.ok(resources,'Use the existing assembled test runtime (HUIZUO_INGEST_TEST_ENTRY or CI font resource root)');
 const {implementationIdentity}=await import('../../app/input/packages/dsh-local-media-drawing/ingest-contract.mjs');
 const closure=await fs.readFile(join(root,'app/input/packages/dsh-local-media-drawing/ingest-closure.mjs'),'utf8');
 const roles=JSON.parse(closure.match(/^const ROLES = (.*);$/m)[1]);
 const files=[];
 const runtimeRoles=new Set(['bundled-python','ffmpeg','ffprobe']);
 for(const row of roles){
  // Local proof may use the already-reviewed media package; CI keeps its assembled entry.
  const mediaEntry=process.env.HUIZUO_INGEST_TEST_MEDIA_ENTRY??resources;
  let path=join(row.role==='ffmpeg'||row.role==='ffprobe'?mediaEntry:resources,row.runtimeRelativePath);
  if(protocolFixture&&!runtimeRoles.has(row.role)){
   const source=join(root,row.runtimeRelativePath);
   const bytes=await fs.readFile(source).catch(e=>{if(e.code!=='ENOENT')throw e;return fs.readFile(path);});
   assert.equal(bytes.length,row.bytes,row.role);assert.equal(sha(bytes),row.sha256,row.role);
   path=join(protocolFixture,'complete-js-python',row.runtimeRelativePath);await fs.mkdir(dirname(path),{recursive:true});await fs.writeFile(path,bytes);
  }
  files.push({role:row.role,path,bytes:row.bytes,sha256:row.sha256});
 }
 const runtime=Object.fromEntries([['ffmpeg','ffmpeg'],['ffprobe','ffprobe'],['bundledPython','bundled-python']].map(([key,role])=>{
  const {path,bytes,sha256}=files.find(row=>row.role===role);return [key,{path,bytes,sha256}];
 }));
 const binding={runtime,implementation:{files,sha256:implementationIdentity(files).sha256}};
 return {binding,roles};
}

async function completeContinuationReady(t,normalEntry=false){
 const {spawn,spawnSync}=await import('node:child_process');
 const {createMediaIngest}=await import('../../app/input/packages/dsh-local-media-drawing/media-ingest.mjs');
 const {createWriterControl}=await import('../../app/input/packages/dsh-local-media-drawing/writer-control.mjs');
 const local=await fs.realpath(await fs.mkdtemp(join(tmpdir(),'r68-continuation-ready-')));t.after(()=>fs.rm(local,{recursive:true,force:true}));
 const {binding,roles}=await completeIngestBinding(local);
 const sourcePath=join(local,normalEntry?'source.mp4':'source.fixture');await fs.writeFile(sourcePath,ownBytes);
 const normal=normalEntry?await normalWriterEntryFixture(t,local,sourcePath):null;
 const member=normal?join(local,'members',normal.ownerKey):join(local,'member');await fs.mkdir(member,{recursive:true,mode:0o700});
 const source={kind:'video',path:sourcePath,sha256:sha(ownBytes)};
 const options={memberRoot:member,ownerKey:normal?.ownerKey??'fixture-owner',operationId:normal?.request.operationId??'fixture-original-op',durationSeconds:1,signal:new AbortController().signal,assertCurrent:async()=>{}};
 const stop=Error('FIXTURE_BEFORE_DISPATCH');let originalRequest;
 const initial=createWriterControl(binding,{runProcess:async(_exe,argv)=>{originalRequest=argv[argv.indexOf('--request')+1];throw stop;}});
 await assert.rejects(createMediaIngest(binding,{writerControl:initial}).prepare(source,options),e=>e===stop);
 // Construct the reviewed historical failure in this temporary fixture only.
 // The old executable is never run; current full pins remain real runtime files.
 const seed=String.raw`import sys,json,copy,hashlib
from pathlib import Path
sys.path.insert(0,sys.argv[1]);import writer_control as w
path=Path(sys.argv[2]);q=json.loads(path.read_text());b=q['binding'];root=Path(b['runRoot'])
def save(p,v,raw=False):
 p.write_bytes(v if raw else w.encode(v));p.chmod(0o600);return {'path':str(p),'bytes':p.stat().st_size,'sha256':hashlib.sha256(p.read_bytes()).hexdigest()}
history=json.loads(${JSON.stringify(JSON.stringify(HISTORICAL_INGEST))})
current_paths={r['role']:r['path'] for r in b['implementation']['files']}
b['implementation']['files']=[{'role':r['role'],'path':current_paths[r['role']],'bytes':r['bytes'],'sha256':r['sha256']} for r in history['files']]
b['runtime']={key:{'path':current_paths[v['role']],'bytes':v['bytes'],'sha256':v['sha256']} for key,v in history['runtime'].items()}
b['implementation']['sha256']=w.ingest.identity({'schemaVersion':1,'files':[{'role':r['role'],'sha256':r['sha256']} for r in sorted(b['implementation']['files'],key=lambda r:r['role'])]})['sha256']
assert b['implementation']['sha256']=='40da41397ef08b1a991ac805318d668579d0554a7d994bb5c03eb1e39c9de0a8'
worker=json.loads(Path(b['worker']['request']['path']).read_text());worker['implementation']=b['implementation'];worker['runtime']=b['runtime'];b['worker']['request']=save(root/'ingest-request.json',worker)
record_id=hashlib.sha256(w.encode({'ownerKey':b['ownerKey'],'operationId':b['operationId'],'kind':'ingest'})).hexdigest();record=root.parent.parent/'writer-records'/record_id
digest=w.bound_hash(b);launch=save(path,q)
save(record/'prepared.json',{'protocolVersion':1,'bindingSha256':digest,'binding':b,'workerExecution':worker['execution']})
failure={'protocolVersion':1,'status':'WRITER_CONTROL_FAILED','requestSha256':launch['sha256'],'code':w.INVALID,'retryable':False,'scratchDisposition':'RETAINED_NOT_PROVEN','failureType':'ValueError'}
stdout=save(root/'stdout.bin',w.encode(failure)+b'\n',True);pc={'directChildReaped':True,'closeObserved':True,'writerTree':'NOT_PROVEN'}
save(record/'outcome.json',{'protocolVersion':1,'bindingSha256':digest,'readyAccepted':False,'exitCode':2,'signal':None,'error':w.INVALID,'secondary':[],'processControl':pc,'cleanupEligible':False})
draw=next(r['path'] for r in b['implementation']['files'] if r['role']=='draw-python')
save(root/'process.json',{'argv':[b['runtime']['bundledPython']['path'],'-I','-B',draw,'writer-control','--request',str(path),'--request-sha256',launch['sha256'],'--ready-fd','3'],'exitCode':2,'signal':None,'error':w.INVALID,'ready':{'completed':False},'stdoutBytes':stdout['bytes'],'requestSha256':b['worker']['request']['sha256'],'processControl':pc,'writerControl':{'recordId':record_id,'bindingSha256':digest,'readySha256':None,'cleanupEligible':False}})
save(root/'.writer-control/state.json',{'protocolVersion':1,'bindingSha256':digest,'phase':'PREPARED'})
print(json.dumps({'root':str(root),'record':str(record)}))
`;
 const seeded=spawnSync(binding.runtime.bundledPython.path,['-I','-B','-c',seed,dirname(binding.implementation.files.find(r=>r.role==='writer-control-python').path),originalRequest],{encoding:'utf8',env:{...process.env,verify_deps_before_run:''},timeout:120000});
 assert.equal(seeded.status,0,seeded.stderr);const historical=JSON.parse(seeded.stdout);
 let runs=0,accepted,actualChild,childExit,childError='';
 const control=createWriterControl(binding,{runProcess:async(executable,argv,runOptions)=>{
  runs++;const script=String.raw`import sys,json,time
from pathlib import Path
sys.path.insert(0,str(Path(sys.argv[1]).parent));import writer_control as w
q=json.loads(Path(sys.argv[2]).read_text());budget={'deadline':time.monotonic()+120}
b=w.validate(q,budget)
with w.opened(b,budget) as ctx:
 w.continue_prepared(ctx,q)
 assert ctx['continuation'] is True
 w.ready(ctx,3)
 assert sys.stdin.readline().strip()=='HOST_ACCEPTED'
 # Intentionally stop before entering the media worker. No TERMINAL success.
 sys.exit(17)
`;
  const child=spawn(executable,['-I','-B','-c',script,argv[2],argv[argv.indexOf('--request')+1]],{stdio:['pipe','pipe','pipe','pipe'],env:{...process.env,verify_deps_before_run:''}});actualChild=child.pid;
  let stderr='',stdout='';child.stderr.on('data',b=>{stderr+=b;});child.stdout.on('data',b=>{stdout+=b;});
  const closed=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',(code,signal)=>resolve({code,signal}));});
  const timer=setTimeout(()=>child.kill('SIGKILL'),30000);
  try{
   const chunks=[];for await(const bytes of child.stdio[3])chunks.push(bytes);
   const ready=Buffer.concat(chunks);assert.ok(ready.length,stderr);
   accepted=await runOptions.ready.accept(ready,new AbortController().signal);
   child.stdin.end('HOST_ACCEPTED\n');const exit=await closed;childExit=exit.code;childError=stderr;
   return {exitCode:exit.code,signal:exit.signal,error:'TEST_STOP_AFTER_REAL_READY',stdout,ready:{completed:true},processControl:{directChildReaped:true,closeObserved:true,writerTree:'NOT_PROVEN'}};
  }finally{clearTimeout(timer);if(child.exitCode===null){child.kill('SIGKILL');await closed;}}
 }});
 const selected=await control.inspectContinuation({recordRoot:join(member,'writer-records'),ownerKey:options.ownerKey,operationId:options.operationId,check:async()=>{}});
 const pins=Object.values(selected.previous.files),before=await Promise.all(pins.map(p=>fs.readFile(p.path)));
 if(normal)await normal.run({source,control,mediaIngest:createMediaIngest(binding,{writerControl:control}),previous:selected.previous});
 else await assert.rejects(createMediaIngest(binding,{writerControl:control}).prepare(source,{...options,writerContinuation:selected.previous}),e=>e.code==='EDIT_INGEST_WORKER_FAILED');
 assert.equal(runs,1);assert.ok(actualChild>0);assert.equal(childExit,17,childError);assert.ok(accepted?.readySha256);
 const saved=JSON.parse(await fs.readFile(join(historical.record,'continuation-accepted.json'),'utf8'));assert.deepEqual(saved,accepted);
 const outcome=JSON.parse(await fs.readFile(join(historical.record,'continuation-outcome.json'),'utf8'));assert.equal(outcome.readyAccepted,true);assert.equal(outcome.cleanupEligible,false);
 for(let i=0;i<pins.length;i++)assert.deepEqual(await fs.readFile(pins[i].path),before[i]);
 await assert.rejects(control.inspectContinuation({recordRoot:join(member,'writer-records'),ownerKey:options.ownerKey,operationId:options.operationId,check:async()=>{}}));assert.equal(runs,1);
 console.log(JSON.stringify({roles:roles.length,childPid:actualChild,childExit,realHostReadyAccepted:true,mediaWorkerRun:false,cleanupEligible:false}));
}

test('complete continuation keeps the original lock through Python READY and real Host acknowledgement without a media worker',t=>completeContinuationReady(t));
test('normal schema and emitted Engine App entry reach the original full writer READY acknowledgement',t=>completeContinuationReady(t,true));

async function normalWriterEntryFixture(t,local,sourcePath){
 const {registerHooks}=await import('node:module');
 registerHooks({resolve(name,context,next){if(name==='@deepseek-ai/dsh-atomic-write')return {url:pathToFileURL(join(root,'packages/util/atomic-write/lib/index.js')).href,shortCircuit:true};return next(name,context);}});
 const {loadHost,createWorld,createHost,SESSION,SID}=await import('./helpers/pipeline-fake-host.mjs');
 const modules=await loadHost(root),world=createWorld({materialsRoot:local}),host=createHost(modules,world,{userData:join(local,'host-journal'),text:'剪辑此素材，先不发布'});
 t.after(()=>fs.rm(host.userData,{recursive:true,force:true}));
 const execute=host.ctx.tools.execute;let request;
 // The nested Host tool pipeline always calls the Core batch API (input.calls). This double
 // answers per call block in that shape; a single-call answer never reaches executeNestedTool,
 // so the journal would record a harness tool error instead of the actual ingest failure.
 host.ctx.tools.execute=async input=>{
  const batch=input.calls!==undefined;
  const calls=batch?input.calls:[{id:input.callId,name:input.name,arguments:input.arguments}];
  const {calls:_batch,...rest}=input;
  const results=[];
  for(const block of calls){
   const name=block.name,args=typeof block.arguments==='string'?JSON.parse(block.arguments):block.arguments;
   if(name==='video_settings_render'){
    request=structuredClone(args.request);
    const value={ok:false,action:'render',error:{code:'EDIT_INGEST_WORKER_FAILED',stage:'render',operationId:request.operationId,execution:{state:'UNKNOWN'},retryable:false}};
    results.push({callId:block.id,result:{value,content:[{type:'text',text:JSON.stringify(value)}]}});
    continue;
   }
   const result=await execute({...rest,name,callId:block.id,arguments:args});
   if(name==='video_settings'&&args.request?.action==='read'&&result.value){
    result.value.taskDefaults={enabled:true,revision:'a'.repeat(64),revocationRevision:0,
     materials:{directory:local,permissionRef:null},output:{directory:local,permissionRef:null},accounts:[],
     budget:{currency:'CNY',amountScale:1000000,perTaskUnits:null,perDayUnits:null,perMonthUnits:null,timeZone:null},
     publication:{platforms:[],visibility:[]},roleRights:[],aiDisclosureAcknowledged:false};
    result.content=[{type:'text',text:JSON.stringify(result.value)}];
   }
   results.push({callId:block.id,result});
  }
  return batch?{results,additionalContexts:[],concluded:false}:results[0].result;
 };
 await host.call('produce_video',{source:sourcePath,trim:{start_ms:0,duration_ms:1000},subtitles:false});
 assert.ok(request,'the actual original Host must save the selected failed render');
 const {sha256:digest}=await import('../../app/agent-host/lib/task-settings.mjs');
 const session=host.ctx.sessions.get(SESSION),accountOwner=session.header.accountOwner,ownerKey=digest(accountOwner);
 const captured={accountOwner,ownerEpoch:request.ownerEpoch,generation:'fixture',assertCurrent(){}};
 const agent={id:SESSION,session},ctx={...host.ctx,agents:new Map([[SESSION,agent]])};
 const {readArkTaskSource,createArkSessionAuthority}=await import('../../app/input/packages/dsh-ark-generation/lib/tools.js');
 const {sameIdentity}=await import('../../app/input/packages/dsh-delivery-results/lib/same-identity.js');
 const app=await fs.readFile(join(root,'app/video-settings.mjs'),'utf8');
 const start=app.indexOf('  async function inspectRenderWriter('),end=app.indexOf('  function resumeOriginalRuns(',start);
 const prepare=app.indexOf('    async prepareIngest(source, options) {'),prepareEnd=app.indexOf('    async verifyIngest(',prepare);
 const {isIngestInitialPreflightRejection,proveIngestDiskSettlement}=await import('../../app/input/packages/dsh-local-media-drawing/media-ingest.mjs');
 const {estimateIngestDisk}=await import('../../app/input/packages/dsh-local-media-drawing/media-disk.mjs');
 const {VideoSettingsEngine}=await import('../../packages/settings/video-settings/lib/types/engine.js');
 const {videoSettingsRenderParameters}=await import('../../packages/settings/video-settings/lib/types/tool-schema.js');
 const {validateJsonSchemaValue}=await import('../../packages/core/tools/lib/types/json-schema.js');
 const validate=value=>validateJsonSchemaValue(videoSettingsRenderParameters,value).length===0;
 return {ownerKey,request,async run({source,control,mediaIngest,previous}){
  const controller=new AbortController(),mediaBudgets=new Map(),writers=new Set();
  const syncFs=await import('node:fs');
  const context={...syncFs,...fs,constants,join,absolute:p=>typeof p==='string'&&p.startsWith('/'),AbortSignal,structuredClone,config:{root:local,userData:host.userData},ctx,closed:false,controller,
   captureOwner:()=>captured,subject:()=>({session,check(){}}),ownerMatches:(a,b)=>digest(a)===digest(b),digest,hash:v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),
   writerControl:control,sessionHandle:()=>SID,selectOriginalRun:modules.pipelines.selectOriginalRun,
   readArkTaskSource,createArkSessionAuthority,sameIdentity,taskSnapshotPin:()=>()=>{},allDiskPlans:()=>[],mediaBudgets,writers,estimateIngestDisk,isIngestInitialPreflightRejection,proveIngestDiskSettlement,
   // The Host settlement boundary: the real proof is consulted only after a returned failure,
   // under the same authority shape the App builds for its own controller.
   diskSettlementAuthority:captured=>({signal:controller.signal,check:()=>{if(closed)fail('VIDEO_SETTINGS_CLOSED');captured.assertCurrent();controller.signal.throwIfAborted();}}),
   mediaIngest,
   fail:code=>{throw Object.assign(Error(code),{code});}};
  const bindings=vm.runInNewContext(app.slice(app.indexOf('  function readOriginalJournal('),start)+app.slice(start,end)+'\n({checkRenderAdmission:inspectRenderWriter,'+app.slice(prepare,prepareEnd)+'})',context);
  const engine=new VideoSettingsEngine({root:join(local,'engine'),captureOwner:()=>captured,
   session:id=>id===SESSION?{id,cwd:session.header.cwd,accountOwner,currentTask:request.task}:undefined,
   capabilities:async()=>({fonts:[],samples:[]}),taskHistory:async()=>({exists:false}),lookupExecution:async()=>undefined,asrPreparation:async()=>undefined,
   assertContentReadPath:path=>assert.equal(path,source.path),inspectSource:async()=>({durationSeconds:1,width:16,height:16}),
   reserveExecution:async()=>{throw Error('media boundary must not be crossed');},ingestExecution:async()=>{throw Error('media boundary must not be crossed');},...bindings});
  t.after(()=>engine.close());
  const input={action:'render',ownerEpoch:captured.ownerEpoch,task:request.task,operationId:request.operationId,targets:[{kind:'editing'}],content:{},
   source:{path:source.path,sha256:source.sha256},clip:request.clip,writerContinuation:{recordId:previous.recordId,preparedSha256:previous.files.prepared.sha256}};
  assert.equal(validate({request:input}),true,JSON.stringify(validate.errors));
  for(const bad of [{...input.writerContinuation,extra:true},{...input.writerContinuation,preparedSha256:'bad'}]){
   if(bad.extra)assert.equal(validate({request:{...input,writerContinuation:bad}}),false);
   const denied=await engine.call({...input,writerContinuation:bad},{sessionId:SESSION});assert.equal(denied.ok,false);
  }
  const before=JSON.stringify(host.readRecord());
  const originals=await Promise.all(Object.values(previous.files).map(p=>fs.readFile(p.path)));
  const {writerContinuation:omit,...noSelector}=input;
  const deniedCases=[noSelector,{...input,ownerEpoch:'wrong-owner'},{...input,task:{...input.task,taskId:'other-task'}},{...input,operationId:'other-operation'},
   {...input,writerContinuation:{...input.writerContinuation,recordId:'f'.repeat(64)}},
   {...input,writerContinuation:{...input.writerContinuation,preparedSha256:'f'.repeat(64)}},
   {...input,source:{...input.source,sha256:'f'.repeat(64)}},{...input,sourceTracks:{video:2}},
   {...input,clip:{startSeconds:0,endSeconds:2}},
   {...input,continuation:{expectedRevision:2,originalInputDigest:'a'.repeat(64),inputRevision:'b'.repeat(64),successorInputDigest:'c'.repeat(64)}}];
  for(const invalid of deniedCases){const denied=await engine.call(invalid,{sessionId:SESSION});assert.equal(denied.ok,false,JSON.stringify(invalid));assert.equal(denied.error.preMediaRejection,undefined);}
  for(let i=0;i<originals.length;i++)assert.deepEqual(await fs.readFile(Object.values(previous.files)[i].path),originals[i]);
  assert.equal(JSON.stringify(host.readRecord()),before);
  await assert.rejects(bindings.prepareIngest(source,{signal:controller.signal,assertCurrent:async()=>{},durationSeconds:1,operationId:input.operationId,
   renderRequest:{...input,writerContinuation:{...input.writerContinuation,recordId:'f'.repeat(64)}},captured,caller:{sessionId:SESSION}}));
  assert.equal(mediaBudgets.size,0,'rejected selector must not retain a new writer disk budget');
  const aborted=new AbortController();aborted.abort();assert.equal((await engine.call(input,{sessionId:SESSION},aborted.signal)).ok,false);
  const admitted=await bindings.checkRenderAdmission(input,{captured,caller:{sessionId:SESSION},signal:controller.signal,assertCurrent:async()=>{}});
  assert.equal(admitted.previous.recordId,previous.recordId,'the real App admission must reach the selected original record');
  const result=await engine.call(input,{sessionId:SESSION});
  assert.equal(result.error?.code,'EDIT_INGEST_WORKER_FAILED',JSON.stringify(result));
  assert.equal(result.error.preMediaRejection,undefined);assert.equal(JSON.stringify(host.readRecord()),before);
  assert.equal((await engine.call(input,{sessionId:SESSION})).ok,false);
 }};
}

test('ingest closure binds both reviewed media files and rejects stale fixed pins',async()=>{
 const {validateIngestBinding}=await import('../../app/input/packages/dsh-local-media-drawing/ingest-closure.mjs');
 const {implementationIdentity}=await import('../../app/input/packages/dsh-local-media-drawing/ingest-contract.mjs');
 const closure=await fs.readFile(join(root,'app/input/packages/dsh-local-media-drawing/ingest-closure.mjs'),'utf8');
 const roles=JSON.parse(closure.match(/^const ROLES = (.*);$/m)[1]);
 const expected=[
  ['ffmpeg',11727536,'00a5a0329d4e014b403fcaaa7404e48af0bd436e966ba3041a1359a2c21bde04'],
  ['ffprobe',11519328,'61c38f568b7b9a57cda2d0b0d2313ede60bab858d6cdc83c813e6dba2bcc8cc8'],
 ];
 assert.deepEqual(roles.filter(r=>expected.some(([role])=>role===r.role)).map(r=>[r.role,r.bytes,r.sha256]),expected);
 const files=roles.map(({role,runtimeRelativePath,bytes,sha256})=>({role,path:'/fixture/'+runtimeRelativePath,bytes,sha256}));
 const runtime=Object.fromEntries([['ffmpeg','ffmpeg'],['ffprobe','ffprobe'],['bundledPython','bundled-python']].map(([key,role])=>{
  const {path,bytes,sha256}=files.find(r=>r.role===role);return [key,{path,bytes,sha256}];
 }));
 const binding={runtime,implementation:{files,sha256:implementationIdentity(files).sha256}};
 assert.deepEqual(validateIngestBinding(binding),binding);
 for(const [role,bytes,sha256] of [
  ['ffmpeg',9457200,'99758c68e4631f60aaf8feb8ae5d753e070b4934a445023440dc9dc9f1970334'],
  ['ffprobe',9249040,'d0090b80109e12b429e68394bfa48e7dc627d65e8479e1e82887a32f3ec428b3'],
  ['ffmpeg',9457376,'5640ae6fc6f18dc95a871962e6c6c393daefa1fd83dbb42ab14a3248e4e3cafd'],
  ['ffprobe',9249216,'b6b159c07ffa6357d2d99c3f62c864c36a6395a5fe221657f9eba9b4af321311'],
 ]){
  const old=structuredClone(binding),row=old.implementation.files.find(r=>r.role===role);
  Object.assign(row,{bytes,sha256});Object.assign(old.runtime[role],{bytes,sha256});
  old.implementation.sha256=implementationIdentity(old.implementation.files).sha256;
  assert.throws(()=>validateIngestBinding(old));
 }
});

test('an archived report retains the complete signed producer, timeline and source evidence contract',async()=>{
 const contract=await import('../../app/input/packages/dsh-local-media-drawing/ingest-contract.mjs');
 const source=JSON.parse(await fs.readFile(new URL('./fixtures/archived-desktop-timeline-ingest.json',import.meta.url),'utf8'));
 const root='/fixture/member/media-ingest';
 assert.deepEqual(contract.validateOriginalDesktopReport(source,root),source);
 for(const change of [
  value=>{value.originalSource.kind='audio';},
  value=>{value.originalSource.path='../other.mov';},
  value=>{value.originalSource.unexpected=true;},
  value=>{value.normalization.implementationSha256='f'.repeat(64);},
  value=>{value.normalization.receipt.result.ingestEncodeCount=0;},
  value=>{value.clock.frameCount+=1;},
  value=>{value.normalization.receipt.sourceSha256='e'.repeat(64);},
  value=>{value.workingSource.path='/fixture/other/working.mov';},
 ]){
   const altered=structuredClone(source);change(altered);
   assert.throws(()=>contract.validateOriginalDesktopReport(altered,root));
 }
});
